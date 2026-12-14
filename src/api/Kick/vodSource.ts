import { rewriteKickAds } from '../../platforms/Kick/playback/playlist.ts';
import { KICK_AD_DOMAINS, type BlockedAdSegment } from '../../platforms/Kick/playback/types.ts';

function parseDirectVodMaster(value: unknown): URL | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    const isKickVodHost = /^(?:stream\.kick\.com|production-kick-vod[.-][a-z0-9.-]+)$/u.test(
      url.hostname,
    );
    return url.protocol === 'https:' &&
      isKickVodHost &&
      /\/media\/hls\/master\.m3u8$/u.test(url.pathname)
      ? url
      : undefined;
  } catch {
    return undefined;
  }
}

function deriveMasterFromUrl(value: unknown, marker: string): URL | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    const index = url.pathname.indexOf(marker);
    if (index === -1) return undefined;
    url.pathname = `${url.pathname.slice(0, index)}/media/hls/master.m3u8`;
    return parseDirectVodMaster(url.href);
  } catch {
    return undefined;
  }
}

function isTrustedVodVariantUrl(url: URL): boolean {
  return (
    url.protocol === 'https:' &&
    (/(?:^|\.)(?:kick\.com|live-video\.net)$/u.test(url.hostname) ||
      (url.hostname.endsWith('.cloudfront.net') &&
        /^\/v1\/(?:master|manifest)\/[^/]+\/production-kick-vod/u.test(url.pathname)))
  );
}

function deriveMasterFromVariantPlaylist(body: string): URL | undefined {
  for (const line of body.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const candidate = deriveMasterFromUrl(trimmed, '/media/hls/');
    if (candidate) return candidate;
  }
  return undefined;
}

async function fetchVodVariantPlaylist(
  masterAddress: string,
  request: typeof fetch,
  signal: AbortSignal,
): Promise<{ body: string; url: string } | undefined> {
  const url = new URL(masterAddress);
  const isKickPlaylist =
    url.protocol === 'https:' &&
    /(?:^|\.)kick\.com$/u.test(url.hostname) &&
    url.pathname.endsWith('.m3u8');
  if (!isKickPlaylist) return undefined;

  const masterResponse = await request(masterAddress, { signal });
  if (!masterResponse.ok) return undefined;

  const masterBody = await masterResponse.text();
  const base = masterResponse.url || masterAddress;

  if (!masterBody.includes('#EXT-X-STREAM-INF:')) {
    return { body: masterBody, url: base };
  }

  const firstVariant = masterBody
    .split(/\r?\n/u)
    .find((line) => line.trim() && !line.startsWith('#'));
  if (!firstVariant) return undefined;

  const variantUrl = new URL(firstVariant.trim(), base);
  if (!isTrustedVodVariantUrl(variantUrl)) return undefined;

  const mediaResponse = await request(variantUrl.href, { signal });
  if (!mediaResponse.ok) return undefined;

  return {
    body: await mediaResponse.text(),
    url: mediaResponse.url || variantUrl.href,
  };
}

export interface VodAdSourceResult {
  address: string;
  inspectedSegments?: BlockedAdSegment[];
}

export function createVodAdSource(request: typeof fetch) {
  const cachedMasters = new Map<string, string>();

  const validateAndCache = async (
    candidate: URL,
    cacheKey: string,
    signal: AbortSignal,
  ): Promise<string | undefined> => {
    const response = await request(candidate.href, { signal });
    if (!response.ok || (response.url && !parseDirectVodMaster(response.url))) return undefined;

    const body = await response.text();
    if (
      signal.aborted ||
      !/^#EXTM3U(?:\r?\n|$)/u.test(body) ||
      !body.includes('#EXT-X-STREAM-INF:')
    ) {
      return undefined;
    }

    // Only reuse unsigned immutable URLs; signed URLs must be resolved fresh.
    if (!candidate.search) {
      cachedMasters.set(cacheKey, candidate.href);
      if (cachedMasters.size > 8) {
        const oldestKey = cachedMasters.keys().next().value;
        if (oldestKey !== undefined) cachedMasters.delete(oldestKey);
      }
    }

    return candidate.href;
  };

  return async (
    channel: string,
    session: Record<string, unknown>,
    playback: Record<string, unknown>,
    routeVideoId: string | undefined,
    signal: AbortSignal,
  ): Promise<VodAdSourceResult | undefined> => {
    signal.throwIfAborted();

    const videoId = typeof session.video_id === 'string' ? session.video_id : routeVideoId;
    if (!videoId || (routeVideoId && videoId !== routeVideoId)) return undefined;

    const directMaster = parseDirectVodMaster(playback.vod);
    if (directMaster) return { address: directMaster.href };

    const cacheKey = `${channel}:${videoId}`;
    const cached = cachedMasters.get(cacheKey);
    if (cached) return { address: cached };

    const directCandidate =
      deriveMasterFromUrl(playback.thumbnail, '/media/thumbnails/') ??
      deriveMasterFromUrl(playback.dvr, '/media/hls/');
    if (directCandidate) {
      const address = await validateAndCache(directCandidate, cacheKey, signal);
      if (address) return { address };
    }

    // Ended VODs often omit playback.thumbnail; derive the direct stream.kick.com master from the manifest.
    if (typeof playback.vod !== 'string') return undefined;
    const variant = await fetchVodVariantPlaylist(playback.vod, request, signal);
    if (!variant || signal.aborted) return undefined;

    const manifestCandidate = deriveMasterFromVariantPlaylist(variant.body);
    if (!manifestCandidate) return undefined;

    const address = await validateAndCache(manifestCandidate, cacheKey, signal);
    if (!address) return undefined;

    const inspectedSegments = rewriteKickAds(variant.body, variant.url, KICK_AD_DOMAINS).segments;
    return { address, inspectedSegments };
  };
}

export async function inspectVodAdSegments(
  masterAddress: string,
  request: typeof fetch,
  signal: AbortSignal,
): Promise<BlockedAdSegment[]> {
  const variant = await fetchVodVariantPlaylist(masterAddress, request, signal);
  if (!variant) return [];
  return rewriteKickAds(variant.body, variant.url, KICK_AD_DOMAINS).segments;
}
