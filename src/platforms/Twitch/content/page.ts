import {
  extractGqlHeaders,
  GQL_URL,
  headersWithoutDeviceId,
  isCsaiOrVodAdUrl,
  rewritePageTokenRequest,
  type GqlHeaders,
} from '../../../api/Twitch/gql.ts';
import { isHermesHost, parseCommercialEvent } from '../../../api/Twitch/hermes.ts';
import { createAdShield } from '../../../shared/overlay.ts';
import { isActivity, isAdBlockedEvent, type Activity } from '../../../shared/types.ts';
import { channelFromUrl } from '../channel.ts';
import { filterPlaylists, type Catalog } from '../playback/playback.ts';
import { startGapJumper } from '../player/continuity.ts';

declare const WORKER_SOURCE: string;

const catalog: Catalog = new Map();
const capturedHeaders: GqlHeaders = {};
const workers = new Set<Worker>();
const rewrittenChannels = new Set<string>();
const shield = createAdShield({
  currentId: () => channelFromUrl(location.href),
  ttlMs: 12_000,
  readCssEnabled: true,
});

let whitelist = new Set<string>();
let activeCommercial: { channel: string; heartbeat: number; endTimer: number } | undefined;

startGapJumper();

function clearCommercial(emitIdle = false): void {
  if (!activeCommercial) return;
  const { channel, heartbeat, endTimer } = activeCommercial;
  window.clearInterval(heartbeat);
  window.clearTimeout(endTimer);
  activeCommercial = undefined;
  if (emitIdle) reportActivity({ id: channel, state: 'idle' });
}

function startCommercial(channel: string, durationSec: number): void {
  clearCommercial(false);
  const pulse = () => {
    if (channelFromUrl(location.href) !== channel || whitelist.has(channel)) {
      clearCommercial(true);
      return;
    }
    reportActivity({ id: channel, state: 'blocking', source: 'embed', quality: 'HD' });
  };
  pulse();
  const heartbeat = window.setInterval(pulse, 8000);
  const endTimer = window.setTimeout(() => clearCommercial(true), durationSec * 1000);
  activeCommercial = { channel, heartbeat, endTimer };
}

window.addEventListener('pagehide', () => clearCommercial(false));
window.addEventListener('popstate', () => {
  if (activeCommercial && channelFromUrl(location.href) !== activeCommercial.channel) {
    clearCommercial(true);
  }
});

function reportActivity(activity: Activity): void {
  if (activity.source && activity.source !== 'embed') {
    clearCommercial(false);
  }
  shield.report(activity);
  window.postMessage({ twitchAdblockerActivity: activity }, location.origin);
}

function reportAdBlocked(kind: 'csai'): void {
  window.postMessage({ twitchAdblockerAdBlocked: { kind } }, location.origin);
}

function postWorkerState(worker: Worker, message: object): void {
  try {
    worker.postMessage(message);
  } catch {
    workers.delete(worker);
  }
}

function broadcastState(target?: Worker): void {
  const message = {
    twitchAdblockerState: {
      whitelist: [...whitelist],
      gqlHeaders: { ...capturedHeaders },
    },
  };

  if (target) {
    postWorkerState(target, message);
    return;
  }

  for (const worker of workers) {
    postWorkerState(worker, message);
  }
}

function mergeCapturedHeaders(found: GqlHeaders): void {
  let changed = false;

  for (const [key, value] of Object.entries(found)) {
    if (value && capturedHeaders[key] !== value) {
      capturedHeaders[key] = value;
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

window.addEventListener('message', (event) => {
  if (event.source !== window || event.origin !== location.origin || !event.data) return;

  const incoming = event.data.twitchAdblockerSettings;
  if (!incoming || typeof incoming !== 'object') return;

  if (typeof incoming.indicator === 'boolean') {
    shield.setEnabled(incoming.indicator);
  }

  if (Array.isArray(incoming.whitelist)) {
    whitelist = new Set(
      incoming.whitelist.filter((item: unknown): item is string => typeof item === 'string'),
    );
    if (activeCommercial && whitelist.has(activeCommercial.channel)) {
      clearCommercial(true);
    }
    broadcastState();
  }
});

window.postMessage({ twitchAdblockerGetSettings: true }, location.origin);

const nativeFetch = window.fetch.bind(window);

const playlistFetch = filterPlaylists(nativeFetch, {
  catalog,
  isWhitelisted: (channel) => whitelist.has(channel),
  getGqlHeaders: () => capturedHeaders,
  getPathname: () => location.pathname,
  onActivity: reportActivity,
  onAdBlocked: reportAdBlocked,
});

async function handleGqlFetch(
  parsed: URL,
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response | undefined> {
  if (parsed.hostname !== 'gql.twitch.tv') return;

  if (parsed.pathname === '/integrity') {
    const response = await nativeFetch(input, init);
    void response
      .clone()
      .json()
      .then((json: { token?: unknown }) => {
        if (typeof json?.token === 'string' && json.token) {
          mergeCapturedHeaders({ 'Client-Integrity': json.token });
        }
      })
      .catch(() => {});
    return response;
  }

  if (parsed.pathname !== '/gql') return;

  mergeCapturedHeaders(extractGqlHeaders(input, init));
  const text = await readBodyText(input, init);
  if (!text) return nativeFetch(input, init);

  const rewritten = rewritePageTokenRequest(text, (channel) => whitelist.has(channel));
  if (!rewritten) return nativeFetch(input, init);

  for (const channel of rewritten.channels) {
    rewrittenChannels.add(channel);
    if (rewrittenChannels.size > 32) {
      rewrittenChannels.delete(rewrittenChannels.values().next().value!);
    }
  }

  const headers = headersWithoutDeviceId(input, init);
  if (input instanceof Request) {
    return nativeFetch(new Request(input, { ...init, headers, body: rewritten.body }));
  }

  return nativeFetch(input, { ...init, headers, body: rewritten.body });
}

window.fetch = async (input, init) => {
  const raw = input instanceof Request ? input.url : String(input);

  if (isCsaiOrVodAdUrl(raw, location.pathname)) {
    reportAdBlocked('csai');
    return new Response('', { status: 200 });
  }

  if (URL.canParse(raw, location.href)) {
    const gqlResponse = await handleGqlFetch(new URL(raw, location.href), input, init);
    if (gqlResponse) return gqlResponse;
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
  if (isCsaiOrVodAdUrl(String(url), location.pathname)) {
    blockedXhrs.add(this);
  } else {
    blockedXhrs.delete(this);
  }

  return nativeXhrOpen.call(this, method, url, async ?? true, username ?? null, password ?? null);
};

XMLHttpRequest.prototype.send = function (body?: Document | XMLHttpRequestBodyInit | null) {
  if (!blockedXhrs.has(this)) {
    return nativeXhrSend.call(this, body);
  }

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
};

// Twitch creates its player worker from a Blob and may revoke the URL immediately.
// Keep a bounded map of original JS blobs so we can prepend WORKER_SOURCE cleanly.
const blobSources = new Map<string, Blob>();
const nativeCreateUrl = URL.createObjectURL.bind(URL);
const nativeRevokeUrl = URL.revokeObjectURL.bind(URL);

URL.createObjectURL = (value) => {
  const url = nativeCreateUrl(value);
  if (value instanceof Blob && (!value.type || /javascript|ecmascript/i.test(value.type))) {
    blobSources.set(url, value);
    if (blobSources.size > 40) {
      blobSources.delete(blobSources.keys().next().value!);
    }
  }
  return url;
};

URL.revokeObjectURL = (url) => {
  blobSources.delete(String(url));
  nativeRevokeUrl(url);
};

function attachWorkerBridge(worker: Worker): void {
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
}

window.Worker = new Proxy(window.Worker, {
  construct(WorkerCtor, args, target) {
    const source = blobSources.get(String(args[0]));
    if (!source) return Reflect.construct(WorkerCtor, args, target);

    const patchedUrl = nativeCreateUrl(
      new Blob([WORKER_SOURCE, '\n', source], { type: 'text/javascript' }),
    );

    try {
      const worker: Worker = Reflect.construct(WorkerCtor, [patchedUrl, ...args.slice(1)], target);
      workers.add(worker);

      const nativeTerminate = worker.terminate.bind(worker);
      worker.terminate = () => {
        workers.delete(worker);
        nativeTerminate();
      };

      broadcastState(worker);
      attachWorkerBridge(worker);
      return worker;
    } catch {
      return Reflect.construct(WorkerCtor, args, target);
    } finally {
      nativeRevokeUrl(patchedUrl);
    }
  },
});

// Passively observe Twitch Hermes commercial notifications so ad breaks prevented
// upfront by the embed token rewrite still surface in the badge and player notice.
window.WebSocket = new Proxy(window.WebSocket, {
  construct(WebSocketCtor, args, target) {
    const ws: WebSocket = Reflect.construct(WebSocketCtor, args, target);
    if (isHermesHost(String(args[0]))) {
      ws.addEventListener('message', (event) => {
        const commercial = parseCommercialEvent(event.data);
        if (!commercial) return;
        const channel = channelFromUrl(location.href);
        if (!channel || whitelist.has(channel) || !rewrittenChannels.has(channel)) return;
        startCommercial(channel, commercial.durationSec);
      });
    }
    return ws;
  },
});
