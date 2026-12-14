export interface Variant {
  url: string;
  codec: string;
  height: number;
  fps: number;
  group: string;
}

const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const MEDIA_HOST_PATTERN =
  /(?:^|\.)(?:ttvnw\.net|live-video\.net|twitchcdn\.net|cloudfront\.net)$/i;

export function isPlaylistHost(host: string): boolean {
  const name = host.toLowerCase();
  if (name === 'usher.ttvnw.net') return true;

  const region =
    /^([^.]+)\.playlist\.(?:ttvnw|live-video)\.net$/.exec(name)?.[1] ??
    /^video-weaver\.([^.]+)\.hls\.ttvnw\.net$/.exec(name)?.[1];

  return Boolean(region && HOST_LABEL.test(region));
}

export function streamFromUrl(url: URL): { id: string; pbp: boolean } | undefined {
  if (url.origin !== 'https://usher.ttvnw.net' || url.username || url.password) return;

  const id = /^\/(?:api\/(?:v2\/)?)?channel\/hls\/(\w{1,25})\.m3u8$/i.exec(url.pathname)?.[1];
  if (!id) return;

  const pbp =
    url.searchParams.get('player_type') === 'picture-by-picture' ||
    url.search.includes('picture-by-picture');

  return { id: id.toLowerCase(), pbp };
}

export function isMediaHost(url: URL): boolean {
  return (
    url.protocol === 'https:' &&
    !url.port &&
    !url.username &&
    !url.password &&
    MEDIA_HOST_PATTERN.test(url.hostname)
  );
}

export function playlistKey(url: URL): string {
  if (url.pathname.startsWith('/v1/playlist/')) {
    return url.origin + url.pathname;
  }

  const key = new URL(url);
  for (const param of ['_HLS_msn', '_HLS_part', '_HLS_skip']) {
    key.searchParams.delete(param);
  }
  key.hash = '';
  return key.href;
}

function parseCodec(line: string): string {
  const codecs = /CODECS="([^"]+)"/
    .exec(line)?.[1]
    ?.toLowerCase()
    .split(/\s*,\s*/);

  const video = codecs?.find((entry) => /^(?:avc[13]|hev1|hvc1|av01|vp09)\b/.test(entry));
  const raw = (video ?? codecs?.[0] ?? '').split('.')[0]!;
  return raw.replace(/^(hev1|hvc1)$/, 'hevc').replace(/^avc[13]$/, 'avc');
}

export function variants(body: string, base: string): Variant[] {
  const result: Variant[] = [];
  const lines = body.split(/\r?\n/);

  for (const [index, line] of lines.entries()) {
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;

    const path = lines[index + 1]?.trim();
    if (!path || path.startsWith('#') || !URL.canParse(path, base)) continue;

    const url = new URL(path, base);
    if (!isMediaHost(url)) continue;

    result.push({
      url: url.href,
      codec: parseCodec(line),
      height: Number(/RESOLUTION=\d+x(\d+)/.exec(line)?.[1] ?? 0),
      fps: Number(/FRAME-RATE=([\d.]+)/.exec(line)?.[1] ?? 0),
      group: /(?:STABLE-VARIANT-ID|VIDEO|IVS-NAME)="([^"]+)"/.exec(line)?.[1] ?? '',
    });
  }

  return result;
}

export function closestVariant(options: Variant[], target: Variant): Variant | undefined {
  const frameDistance = (variant: Variant) => {
    if (!variant.fps) return Infinity;
    return target.fps ? Math.abs(variant.fps - target.fps) : -variant.fps;
  };

  return options
    .filter(
      (variant) =>
        variant.codec === target.codec && Boolean(variant.height) === Boolean(target.height),
    )
    .sort(
      (a, b) =>
        Math.abs(a.height - target.height) - Math.abs(b.height - target.height) ||
        frameDistance(a) - frameDistance(b) ||
        Number(b.group === target.group) - Number(a.group === target.group) ||
        b.height - a.height ||
        b.fps - a.fps,
    )[0];
}
