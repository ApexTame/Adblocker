import { createLiveAdSource } from '../../../api/Kick/liveSource.ts';
import { rewriteKickAds } from '../playback/playlist.ts';
import {
  KICK_AD_DOMAINS,
  KICK_WORKER_PROTOCOL,
  replaceResponseBody,
  type KickWorkerReport,
  type KickWorkerSettings,
} from '../playback/types.ts';

interface KickWorkerInit {
  entry: string;
  settings: KickWorkerSettings;
  isModule: boolean;
}

type KickWorkerScope = typeof globalThis & {
  __TA_KICK_INIT__?: KickWorkerInit;
  importScripts?: (...urls: string[]) => void;
  postMessage: (message: KickWorkerReport) => void;
};

const scope = globalThis as KickWorkerScope;
const initConfig = scope.__TA_KICK_INIT__;
delete scope.__TA_KICK_INIT__;

if (initConfig) {
  const { entry, settings: initialSettings, isModule } = initConfig;
  const nativeFetch = scope.fetch.bind(scope);
  const resolveLiveSource = createLiveAdSource(nativeFetch);

  const state = { settings: initialSettings, revision: 0, ready: false };
  const pendingMessages: MessageEventInit[] = [];
  const reportedIds = new Set<string>();
  const separateAudioPaths = new Set<string>();
  const liveMediaPaths = new Set<string>();
  let cancellation = new AbortController();

  const normalizeMediaPath = (address: string, base: string): string => {
    const url = new URL(address, base);
    return `${url.origin}${url.pathname}`;
  };

  const addBounded = (set: Set<string>, value: string, limit: number): void => {
    set.add(value);
    if (set.size > limit) {
      const oldest = set.values().next().value;
      if (oldest !== undefined) set.delete(oldest);
    }
  };

  const collectPlaylistReferences = (body: string): string[] => {
    const references: string[] = [];
    for (const line of body.split('\n')) {
      const text = line.trim();
      if (!text) continue;
      if (text.startsWith('#')) {
        for (const match of text.matchAll(/\bURI="([^"]+)"/gu)) {
          if (match[1]) references.push(match[1]);
        }
      } else {
        references.push(text);
      }
    }
    return references;
  };

  const recordSeparateAudioTracks = (body: string, base: string): void => {
    if (!/#EXT-X-MEDIA:[^\n]*\bTYPE=AUDIO\b|#EXT-X-STREAM-INF:[^\n]*\bAUDIO=/u.test(body)) return;
    for (const reference of collectPlaylistReferences(body)) {
      addBounded(separateAudioPaths, normalizeMediaPath(reference, base), 256);
    }
  };

  const isVodPlaylistUrl = (url: URL): boolean =>
    /^production-kick-vod[.-]/u.test(url.hostname) ||
    url.hostname === 'stream.kick.com' ||
    (url.hostname === 'web.kick.com' && url.pathname === '/api/v1/stream/manifest.m3u8') ||
    (url.hostname.endsWith('.cloudfront.net') &&
      /^\/v1\/(?:master|manifest)\/[^/]+\/production-kick-vod/u.test(url.pathname));

  const isValidSettings = (value: unknown): value is KickWorkerSettings => {
    if (!value || typeof value !== 'object') return false;
    const next = value as Partial<KickWorkerSettings>;
    return (
      typeof next.blockLiveAds === 'boolean' &&
      typeof next.blockVodAds === 'boolean' &&
      typeof next.liveChannel === 'string' &&
      (next.liveChannel === '' || /^[a-z0-9_-]{1,100}$/u.test(next.liveChannel)) &&
      typeof next.channel === 'string' &&
      next.channel.length <= 100 &&
      Array.isArray(next.whitelist) &&
      next.whitelist.length <= 100 &&
      next.whitelist.every(
        (channel) => typeof channel === 'string' && /^[a-z0-9_-]{1,100}$/u.test(channel),
      )
    );
  };

  scope.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const { settings, revision } = state;
    const activeSignal = cancellation.signal;
    const url = new URL(input instanceof Request ? input.url : String(input), entry);
    const response = await nativeFetch(input instanceof Request ? input : url.href, init);

    if (
      (!settings.blockLiveAds && !settings.blockVodAds) ||
      !response.ok ||
      !/\.m3u8$/iu.test(url.pathname)
    ) {
      return response;
    }

    try {
      const body = await response.clone().text();
      const source = response.url || url.href;
      const whitelisted = settings.whitelist.includes(settings.channel);

      const canBlockLive =
        settings.blockLiveAds &&
        !whitelisted &&
        Boolean(settings.liveChannel) &&
        settings.liveChannel === settings.channel &&
        /(?:^|\.)live-video\.net$/u.test(url.hostname);

      let isLiveMedia = canBlockLive && liveMediaPaths.has(normalizeMediaPath(url.href, entry));
      let workingBody = body;

      if (
        canBlockLive &&
        body.includes('#EXT-X-STREAM-INF:') &&
        /#EXT-X-CUE-OUT|stitched-ad/iu.test(body)
      ) {
        const cleanMaster = await resolveLiveSource(settings.liveChannel, activeSignal);
        // Match the IVS channel path so another player's stream is never substituted.
        if (cleanMaster && new URL(cleanMaster.address).pathname === url.pathname) {
          workingBody = cleanMaster.playlist;
          isLiveMedia = true;
          for (const reference of collectPlaylistReferences(workingBody)) {
            addBounded(liveMediaPaths, normalizeMediaPath(reference, cleanMaster.address), 256);
          }
        }
      }

      recordSeparateAudioTracks(workingBody, source);

      const isVodPlaylist = settings.blockVodAds && !whitelisted && isVodPlaylistUrl(url);
      const preserveTimeline =
        separateAudioPaths.has(normalizeMediaPath(url.href, entry)) ||
        separateAudioPaths.has(normalizeMediaPath(source, entry));

      const adResult =
        isVodPlaylist || isLiveMedia
          ? rewriteKickAds(workingBody, source, KICK_AD_DOMAINS, preserveTimeline)
          : { playlist: workingBody, segments: [] };

      const callerSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      if (callerSignal?.aborted || revision !== state.revision) return response;

      if (adResult.playlist === body) return response;

      const replacement = replaceResponseBody(
        response,
        adResult.playlist,
        'application/vnd.apple.mpegurl',
      );
      const freshSegments = adResult.segments.filter(({ id }) => !reportedIds.has(id));

      if (freshSegments.length) {
        for (const { id } of freshSegments) addBounded(reportedIds, id, 4_096);
        scope.postMessage({
          name: KICK_WORKER_PROTOCOL,
          kind: isVodPlaylist ? 'vod' : 'live',
          channel: settings.channel,
          segments: freshSegments,
        });
      }

      return replacement;
    } catch {
      return response;
    }
  };

  scope.addEventListener('message', (event: MessageEvent<unknown>) => {
    const message = event.data as { name?: string; settings?: unknown } | null;
    if (message?.name === KICK_WORKER_PROTOCOL) {
      event.stopImmediatePropagation();
      if (!isValidSettings(message.settings)) return;
      state.settings = message.settings;
      state.revision += 1;
      liveMediaPaths.clear();
      cancellation.abort();
      cancellation = new AbortController();
      return;
    }

    if (!state.ready) {
      event.stopImmediatePropagation();
      pendingMessages.push({
        data: event.data,
        origin: event.origin,
        lastEventId: event.lastEventId,
        ports: [...event.ports],
      });
    }
  });

  const loadEntry = isModule
    ? () => import(/* @vite-ignore */ entry)
    : () => {
        scope.importScripts?.(entry);
      };

  Promise.resolve()
    .then(loadEntry)
    .then(() => {
      state.ready = true;
      for (const message of pendingMessages.splice(0)) {
        scope.dispatchEvent(new MessageEvent('message', message));
      }
    })
    .catch((error: unknown) => {
      pendingMessages
        .splice(0)
        .forEach((message) => message.ports?.forEach((port) => port.close()));
      setTimeout(() => {
        throw error;
      });
    });
}
