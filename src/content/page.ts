import { isActivity, isAdBlockedEvent, type Activity } from '../common/activity.ts';
import {
  extractGqlHeaders,
  GQL_URL,
  headersWithoutDeviceId,
  isCsaiOrVodAdUrl,
  rewritePageTokenRequest,
  type GqlHeaders,
} from '../common/playback/gql.ts';
import { filterPlaylists, type Catalog } from '../common/playback/playback.ts';
import { startGapJumper } from '../player/continuity.ts';
import { shieldAdBreaks } from '../player/shield.ts';

declare const WORKER_SOURCE: string;

const catalog: Catalog = new Map();
const updateBadge = shieldAdBreaks();
startGapJumper();

let whitelist = new Set<string>();
const capturedHeaders: GqlHeaders = {};
const workers = new Set<Worker>();

function broadcastState(target?: Worker) {
  const message = {
    twitchAdblockerState: {
      whitelist: [...whitelist],
      gqlHeaders: { ...capturedHeaders },
    },
  };
  if (target) {
    try {
      target.postMessage(message);
    } catch {
      workers.delete(target);
    }
    return;
  }
  for (const worker of workers) {
    try {
      worker.postMessage(message);
    } catch {
      workers.delete(worker);
    }
  }
}

function reportActivity(activity: Activity) {
  updateBadge(activity);
  window.postMessage({ twitchAdblockerActivity: activity }, location.origin);
}

function reportAdBlocked(kind: 'csai') {
  window.postMessage({ twitchAdblockerAdBlocked: { kind } }, location.origin);
}

window.addEventListener('message', (event) => {
  if (event.source !== window || event.origin !== location.origin || !event.data) return;
  const incoming = event.data.twitchAdblockerSettings;
  if (incoming && typeof incoming === 'object' && Array.isArray(incoming.whitelist)) {
    whitelist = new Set(
      incoming.whitelist.filter((item: unknown): item is string => typeof item === 'string'),
    );
    broadcastState();
  }
});
window.postMessage({ twitchAdblockerGetSettings: true }, location.origin);

const nativeFetch = window.fetch.bind(window);

function mergeHeaders(found: GqlHeaders) {
  let changed = false;
  for (const [k, v] of Object.entries(found)) {
    if (v && capturedHeaders[k] !== v) {
      capturedHeaders[k] = v;
      changed = true;
    }
  }
  if (changed) broadcastState();
}

async function readBodyText(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<string | undefined> {
  if (typeof init?.body === 'string') return init.body;
  if (input instanceof Request) {
    try {
      return await input.clone().text();
    } catch {
      return;
    }
  }
}

const playlistFetch = filterPlaylists(nativeFetch, {
  catalog,
  isWhitelisted: (channel) => whitelist.has(channel),
  getGqlHeaders: () => capturedHeaders,
  getPathname: () => location.pathname,
  onActivity: reportActivity,
  onAdBlocked: reportAdBlocked,
});

window.fetch = async (input, init) => {
  const raw = input instanceof Request ? input.url : String(input);

  if (isCsaiOrVodAdUrl(raw, location.pathname)) {
    reportAdBlocked('csai');
    return new Response('', { status: 200 });
  }

  if (URL.canParse(raw, location.href)) {
    const parsed = new URL(raw, location.href);
    if (parsed.hostname === 'gql.twitch.tv' && parsed.pathname === '/integrity') {
      const response = await nativeFetch(input, init);
      void response
        .clone()
        .json()
        .then((json: { token?: unknown }) => {
          if (typeof json?.token === 'string' && json.token) {
            mergeHeaders({ 'Client-Integrity': json.token });
          }
        })
        .catch(() => {});
      return response;
    }

    if (parsed.hostname === 'gql.twitch.tv' && parsed.pathname === '/gql') {
      mergeHeaders(extractGqlHeaders(input, init));
      const text = await readBodyText(input, init);
      if (text) {
        const rewritten = rewritePageTokenRequest(text, (channel) => whitelist.has(channel));
        if (rewritten) {
          const nextHeaders = headersWithoutDeviceId(input, init);
          if (input instanceof Request) {
            const next = new Request(input, {
              ...init,
              headers: nextHeaders,
              body: rewritten.body,
            });
            return nativeFetch(next);
          }
          return nativeFetch(input, {
            ...init,
            headers: nextHeaders,
            body: rewritten.body,
          });
        }
      }
      return nativeFetch(input, init);
    }
  }

  return playlistFetch(input, init);
};

// Block CSAI / VOD ad requests sent via XMLHttpRequest as well.
const nativeXhrOpen = XMLHttpRequest.prototype.open;
const nativeXhrSend = XMLHttpRequest.prototype.send;
const blockedXhrs = new WeakSet<XMLHttpRequest>();

XMLHttpRequest.prototype.open = function (
  method: string,
  url: string | URL,
  async?: boolean,
  username?: string | null,
  password?: string | null,
) {
  const href = String(url);
  if (isCsaiOrVodAdUrl(href, location.pathname)) {
    blockedXhrs.add(this);
  } else {
    blockedXhrs.delete(this);
  }
  return nativeXhrOpen.call(this, method, url, async ?? true, username ?? null, password ?? null);
};

XMLHttpRequest.prototype.send = function (body?: Document | XMLHttpRequestBodyInit | null) {
  if (blockedXhrs.has(this)) {
    blockedXhrs.delete(this);
    reportAdBlocked('csai');
    Object.defineProperties(this, {
      readyState: { value: 4, configurable: true },
      status: { value: 200, configurable: true },
      statusText: { value: 'OK', configurable: true },
      response: { value: '', configurable: true },
      responseText: { value: '', configurable: true },
    });
    queueMicrotask(() => {
      this.dispatchEvent(new Event('readystatechange'));
      this.dispatchEvent(new ProgressEvent('load'));
      this.dispatchEvent(new ProgressEvent('loadend'));
    });
    return;
  }
  return nativeXhrSend.call(this, body);
};

// Twitch creates its player worker from a Blob, then can revoke the URL
// immediately. Keep a bounded set of the original blobs to prepend the hook
// without synchronous XHR, evaluating strings, or racing URL revocation.
const sources = new Map<string, Blob>();
const create = URL.createObjectURL.bind(URL);
const revoke = URL.revokeObjectURL.bind(URL);

URL.createObjectURL = (value) => {
  const url = create(value);
  if (value instanceof Blob && (!value.type || /javascript|ecmascript/i.test(value.type))) {
    sources.set(url, value);
    if (sources.size > 40) sources.delete(sources.keys().next().value!);
  }
  return url;
};
URL.revokeObjectURL = (url) => {
  sources.delete(String(url));
  revoke(url);
};

window.Worker = new Proxy(window.Worker, {
  construct(Worker, args, target) {
    const source = sources.get(String(args[0]));
    if (!source) return Reflect.construct(Worker, args, target);
    const patched = create(new Blob([WORKER_SOURCE, '\n', source], { type: 'text/javascript' }));
    try {
      const worker: Worker = Reflect.construct(Worker, [patched, ...args.slice(1)], target);
      workers.add(worker);
      const nativeTerminate = worker.terminate.bind(worker);
      worker.terminate = () => {
        workers.delete(worker);
        nativeTerminate();
      };
      broadcastState(worker);
      worker.addEventListener(
        'message',
        (event) => {
          const activity = event.data?.twitchAdblockerActivity;
          if (isActivity(activity)) {
            event.stopImmediatePropagation();
            reportActivity(activity);
            return;
          }
          const adBlocked = event.data?.twitchAdblockerAdBlocked;
          if (isAdBlockedEvent(adBlocked)) {
            event.stopImmediatePropagation();
            reportAdBlocked(adBlocked.kind);
            return;
          }
          const gqlReq = event.data?.twitchAdblockerGql;
          if (gqlReq && typeof gqlReq === 'object' && event.ports[0]) {
            event.stopImmediatePropagation();
            const port = event.ports[0];
            void nativeFetch(GQL_URL, {
              method: 'POST',
              headers: gqlReq.headers,
              body: gqlReq.body,
              credentials: 'omit',
              cache: 'no-store',
            })
              .then(async (res) => ({ status: res.status, body: await res.text() }))
              .catch(() => ({ status: 0, body: '' }))
              .then((result) => {
                port.postMessage(result);
                port.close();
              });
            return;
          }
          const key = event.data?.twitchAdblockerPlaylist;
          const reply = event.ports[0];
          if (typeof key !== 'string' || !reply) return;
          event.stopImmediatePropagation();
          const match = catalog.get(key);
          reply.postMessage(
            match
              ? { channel: match.channel, target: match.target, masterUrl: match.masterUrl }
              : undefined,
          );
          reply.close();
        },
        true,
      );
      return worker;
    } catch {
      return Reflect.construct(Worker, args, target);
    } finally {
      revoke(patched);
    }
  },
});
