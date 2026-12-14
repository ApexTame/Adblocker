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
import { classifyWorkerTarget, extractImportedUrls, PAGE_SENTINEL } from './compat.ts';

declare const WORKER_SOURCE: string;

const MAX_INSPECT_BLOB_BYTES = 2 * 1024 * 1024;
const PATCHED_BLOB_TTL_MS = 10_000;
const SOURCE_REVOKE_GRACE_MS = 1_000;

const pageScope = window as unknown as Record<symbol, boolean | undefined>;
const pageGuard = Symbol.for(PAGE_SENTINEL);

function installTwitchPage(): void {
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
  // Keep a bounded map of JS blobs and defer revoking patched worker URLs so chained wrappers stay valid.
  const blobSources = new Map<string, Blob>();
  const pendingRevokes = new Map<string, number>();
  const pendingSourceEvictions = new Map<string, number>();
  const nativeCreateUrl = URL.createObjectURL.bind(URL);
  const nativeRevokeUrl = URL.revokeObjectURL.bind(URL);

  function schedulePatchedRevoke(url: string): void {
    const timer = window.setTimeout(() => {
      pendingRevokes.delete(url);
      nativeRevokeUrl(url);
    }, PATCHED_BLOB_TTL_MS);
    pendingRevokes.set(url, timer);
  }

  function flushPendingBlobs(): void {
    for (const [url, timer] of pendingRevokes) {
      window.clearTimeout(timer);
      nativeRevokeUrl(url);
    }
    pendingRevokes.clear();
    for (const timer of pendingSourceEvictions.values()) {
      window.clearTimeout(timer);
    }
    pendingSourceEvictions.clear();
    blobSources.clear();
  }

  URL.createObjectURL = (value) => {
    const url = nativeCreateUrl(value);
    if (value instanceof Blob && (!value.type || /javascript|ecmascript/i.test(value.type))) {
      const staleEviction = pendingSourceEvictions.get(url);
      if (staleEviction !== undefined) {
        window.clearTimeout(staleEviction);
        pendingSourceEvictions.delete(url);
      }
      blobSources.set(url, value);
      if (blobSources.size > 40) {
        const oldest = blobSources.keys().next().value;
        if (oldest !== undefined) blobSources.delete(oldest);
      }
    }
    return url;
  };

  URL.revokeObjectURL = (url) => {
    const key = String(url);
    if (blobSources.has(key) && !pendingSourceEvictions.has(key)) {
      const timer = window.setTimeout(() => {
        pendingSourceEvictions.delete(key);
        blobSources.delete(key);
      }, SOURCE_REVOKE_GRACE_MS);
      pendingSourceEvictions.set(key, timer);
    }
    nativeRevokeUrl(url);
  };

  function readBlobTextSync(url: string, fallbackBlob?: Blob): string | undefined {
    if (fallbackBlob && fallbackBlob.size > MAX_INSPECT_BLOB_BYTES) return undefined;

    const readDirect = (targetUrl: string): string | undefined => {
      try {
        const xhr = new XMLHttpRequest();
        nativeXhrOpen.call(xhr, 'GET', targetUrl, false);
        nativeXhrSend.call(xhr, null);
        if (
          xhr.status === 200 ||
          (xhr.status === 0 && typeof xhr.responseText === 'string' && xhr.responseText.length > 0)
        ) {
          return xhr.responseText;
        }
      } catch {
        // Unreadable or already-revoked blob URL.
      }
      return undefined;
    };

    const direct = readDirect(url);
    if (direct !== undefined) return direct;

    if (!fallbackBlob) return undefined;
    const tempUrl = nativeCreateUrl(fallbackBlob);
    try {
      return readDirect(tempUrl);
    } finally {
      nativeRevokeUrl(tempUrl);
    }
  }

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
      const rawUrl = args[0] !== undefined ? String(args[0]) : '';
      const options = args[1] as WorkerOptions | undefined;
      if (!rawUrl || options?.type === 'module') {
        return Reflect.construct(WorkerCtor, args, target);
      }

      const capturedBlob = rawUrl.startsWith('blob:') ? blobSources.get(rawUrl) : undefined;
      let sourceText: string | undefined;
      let nestedSourceText: string | undefined;

      if (rawUrl.startsWith('blob:')) {
        sourceText = readBlobTextSync(rawUrl, capturedBlob);
        if (sourceText === undefined) {
          return Reflect.construct(WorkerCtor, args, target);
        }

        const nestedBlobUrl = extractImportedUrls(sourceText).find((imported) =>
          imported.startsWith('blob:'),
        );
        if (nestedBlobUrl) {
          nestedSourceText = readBlobTextSync(nestedBlobUrl, blobSources.get(nestedBlobUrl));
        }
      }

      const decision = classifyWorkerTarget(
        rawUrl,
        options,
        sourceText,
        location.href,
        nestedSourceText,
      );

      if (decision.action === 'ignore') {
        return Reflect.construct(WorkerCtor, args, target);
      }

      const patchedBlob =
        decision.action === 'patch-blob'
          ? new Blob([WORKER_SOURCE, '\n', capturedBlob ?? decision.sourceText], {
              type: 'text/javascript',
            })
          : new Blob(
              [WORKER_SOURCE, '\nimportScripts(', JSON.stringify(decision.scriptUrl), ');\n'],
              { type: 'text/javascript' },
            );
      const patchedUrl = nativeCreateUrl(patchedBlob);

      try {
        const worker: Worker = Reflect.construct(
          WorkerCtor,
          [patchedUrl, ...args.slice(1)],
          target,
        );
        schedulePatchedRevoke(patchedUrl);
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
        nativeRevokeUrl(patchedUrl);
        return Reflect.construct(WorkerCtor, args, target);
      }
    },
  });

  window.addEventListener('pagehide', () => {
    clearCommercial(false);
    flushPendingBlobs();
    workers.clear();
  });
  window.addEventListener('popstate', () => {
    if (activeCommercial && channelFromUrl(location.href) !== activeCommercial.channel) {
      clearCommercial(true);
    }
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
}

if (!pageScope[pageGuard]) {
  pageScope[pageGuard] = true;
  installTwitchPage();
}
