import {
  extractGqlHeaders,
  GQL_URL,
  headersWithoutDeviceId,
  inspectGqlResponse,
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
const subscribedChannels = new Set<string>();
const channelProfiles = new Map<string, { avatar?: string; displayName?: string }>();
const shield = createAdShield({
  currentId: () => channelFromUrl(location.href),
  ttlMs: 12_000,
  readCssEnabled: true,
});

let whitelist = new Set<string>();
let activeCommercial: { channel: string; heartbeat: number; endTimer: number } | undefined;

function isBypassed(channel: string): boolean {
  return whitelist.has(channel) || subscribedChannels.has(channel);
}

function currentChannelBypassed(): boolean {
  const channel = channelFromUrl(location.href);
  return Boolean(channel && isBypassed(channel));
}

function setBounded<T>(set: Set<T>, value: T, limit = 128, pin?: T): void {
  set.delete(value);
  set.add(value);
  if (set.size <= limit) return;
  for (const candidate of set) {
    if (candidate !== pin && candidate !== value) {
      set.delete(candidate);
      if (set.size <= limit) break;
    }
  }
}

function mapBounded<K, V>(map: Map<K, V>, key: K, value: V, limit = 128, pin?: K): void {
  map.delete(key);
  map.set(key, value);
  if (map.size <= limit) return;
  for (const candidate of map.keys()) {
    if (candidate !== pin && candidate !== key) {
      map.delete(candidate);
      if (map.size <= limit) break;
    }
  }
}

function setSubscribed(channel: string, subscribed: boolean, notifyBridge = true): void {
  const had = subscribedChannels.has(channel);
  if (subscribed === had) {
    if (subscribed) setBounded(subscribedChannels, channel, 128, channelFromUrl(location.href));
    return;
  }
  if (subscribed) {
    setBounded(subscribedChannels, channel, 128, channelFromUrl(location.href));
    rewrittenChannels.delete(channel);
    if (activeCommercial?.channel === channel) clearCommercial(true);
    shield.report({ id: channel, state: 'idle' });
  } else {
    subscribedChannels.delete(channel);
  }
  broadcastState();
  if (notifyBridge) {
    window.postMessage({ twitchAdblockerSubStatus: { channel, subscribed } }, location.origin);
  }
}

function processGqlPayload(payload: unknown): void {
  const activeChannel = channelFromUrl(location.href);
  for (const info of inspectGqlResponse(payload)) {
    if (info.avatar || info.displayName) {
      const prev = channelProfiles.get(info.channel);
      const avatar = info.avatar ?? prev?.avatar;
      const displayName = info.displayName ?? prev?.displayName;
      const next = {
        ...(avatar ? { avatar } : {}),
        ...(displayName ? { displayName } : {}),
      };
      mapBounded(channelProfiles, info.channel, next, 128, activeChannel);
      if (next.avatar !== prev?.avatar || next.displayName !== prev?.displayName) {
        window.postMessage(
          { twitchAdblockerProfile: { channel: info.channel, ...next } },
          location.origin,
        );
      }
    }

    if (typeof info.subscribed === 'boolean') {
      setSubscribed(info.channel, info.subscribed);
    }
  }
}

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
    if (channelFromUrl(location.href) !== channel || isBypassed(channel)) {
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
      whitelist: [...new Set([...whitelist, ...subscribedChannels])],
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

  const domSub = event.data.twitchAdblockerDomSub;
  if (
    domSub &&
    typeof domSub === 'object' &&
    typeof domSub.channel === 'string' &&
    /^\w{1,25}$/.test(domSub.channel) &&
    typeof domSub.subscribed === 'boolean'
  ) {
    setSubscribed(domSub.channel.toLowerCase(), domSub.subscribed, false);
    return;
  }

  const incoming = event.data.twitchAdblockerSettings;
  if (!incoming || typeof incoming !== 'object') return;

  if (typeof incoming.indicator === 'boolean') {
    shield.setEnabled(incoming.indicator);
  }

  if (Array.isArray(incoming.whitelist)) {
    whitelist = new Set(
      incoming.whitelist.filter((item: unknown): item is string => typeof item === 'string'),
    );
    if (activeCommercial && isBypassed(activeCommercial.channel)) {
      clearCommercial(true);
    }
    broadcastState();
  }
});

window.postMessage({ twitchAdblockerGetSettings: true }, location.origin);

const nativeFetch = window.fetch.bind(window);

const playlistFetch = filterPlaylists(nativeFetch, {
  catalog,
  isWhitelisted: isBypassed,
  getGqlHeaders: () => capturedHeaders,
  getPathname: () => location.pathname,
  onActivity: reportActivity,
  onAdBlocked: reportAdBlocked,
});

function observeGqlResponse(response: Response): Response {
  void response
    .clone()
    .json()
    .then(processGqlPayload)
    .catch(() => {});
  return response;
}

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
  if (!text) return observeGqlResponse(await nativeFetch(input, init));

  const rewritten = rewritePageTokenRequest(text, isBypassed);
  if (!rewritten) return observeGqlResponse(await nativeFetch(input, init));

  const activeChannel = channelFromUrl(location.href);
  for (const channel of rewritten.channels) {
    setBounded(rewrittenChannels, channel, 64, activeChannel);
  }

  const headers = headersWithoutDeviceId(input, init);
  const response =
    input instanceof Request
      ? await nativeFetch(new Request(input, { ...init, headers, body: rewritten.body }))
      : await nativeFetch(input, { ...init, headers, body: rewritten.body });
  return observeGqlResponse(response);
}

window.fetch = async (input, init) => {
  const raw = input instanceof Request ? input.url : String(input);

  if (isCsaiOrVodAdUrl(raw, location.pathname) && !currentChannelBypassed()) {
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
  if (isCsaiOrVodAdUrl(String(url), location.pathname) && !currentChannelBypassed()) {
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
        if (!channel || isBypassed(channel) || !rewrittenChannels.has(channel)) return;
        startCommercial(channel, commercial.durationSec);
      });
    }
    return ws;
  },
});
