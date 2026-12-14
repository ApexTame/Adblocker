import { fetchKickChannel } from './channel.ts';

export interface LiveAdSource {
  address: string;
  playlist: string;
}

function isTrustedLivePlaylistUrl(url: URL): boolean {
  return (
    url.protocol === 'https:' &&
    /(?:^|\.)live-video\.net$/u.test(url.hostname) &&
    url.pathname.endsWith('.m3u8')
  );
}

function absolutizePlaylist(body: string, base: URL): string {
  return body
    .split(/\r?\n/u)
    .map((line) => {
      if (!line.trim()) return line;
      if (!line.startsWith('#')) return new URL(line.trim(), base).href;
      return line.replace(
        /\bURI="([^"]+)"/gu,
        (_match, uri: string) => `URI="${new URL(uri, base).href}"`,
      );
    })
    .join('\n');
}

export function createLiveAdSource(
  request: typeof fetch,
  loadChannel: typeof fetchKickChannel = fetchKickChannel,
) {
  const cachedAddresses = new Map<string, { url: string; expiresAt: number }>();

  return async (channel: string, signal: AbortSignal): Promise<LiveAdSource | undefined> => {
    if (signal.aborted || !/^[a-z0-9_-]{1,100}$/u.test(channel)) return undefined;

    const deadline = AbortSignal.any([signal, AbortSignal.timeout(4_500)]);

    try {
      const cached = cachedAddresses.get(channel);
      let sourceUrl = cached && cached.expiresAt > Date.now() ? cached.url : undefined;

      if (!sourceUrl) {
        const channelData = await loadChannel(channel, deadline, 'no-store', request);
        if (!channelData.livestream || typeof channelData.playback_url !== 'string') {
          return undefined;
        }
        sourceUrl = channelData.playback_url;
      }

      const parsedUrl = new URL(sourceUrl);
      if (!isTrustedLivePlaylistUrl(parsedUrl)) return undefined;

      const response = await request(parsedUrl.href, { signal: deadline, cache: 'no-store' });
      const resolvedBase = new URL(response.url || parsedUrl.href);
      if (!response.ok || !isTrustedLivePlaylistUrl(resolvedBase)) return undefined;

      const body = await response.text();
      const isCleanMaster =
        !deadline.aborted &&
        /^#EXTM3U(?:\r?\n|$)/u.test(body) &&
        body.includes('#EXT-X-STREAM-INF:') &&
        !/#EXT-X-CUE-OUT|stitched-ad/iu.test(body);

      if (!isCleanMaster) return undefined;

      cachedAddresses.set(channel, { url: resolvedBase.href, expiresAt: Date.now() + 30_000 });
      if (cachedAddresses.size > 8) {
        const oldestKey = cachedAddresses.keys().next().value;
        if (oldestKey !== undefined) cachedAddresses.delete(oldestKey);
      }

      // Never cache playlist bodies: IVS requires fresh SERVER-TIME values for live latency measurement.
      return {
        address: resolvedBase.href,
        playlist: absolutizePlaylist(body, resolvedBase),
      };
    } catch {
      return undefined;
    }
  };
}
