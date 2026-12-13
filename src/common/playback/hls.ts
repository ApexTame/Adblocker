export type Variant = {
  url: string;
  codec: string;
  height: number;
  fps: number;
  group: string;
};

export type AdClass = 'none' | 'marked_live' | 'ssai';

export type AdDetection = {
  kind: AdClass;
  adSegments: number[];
  stitched: boolean;
};

const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

export function isPlaylistHost(host: string): boolean {
  const name = host.toLowerCase();
  if (name === 'usher.ttvnw.net') return true;
  const region =
    /^([^.]+)\.playlist\.(?:ttvnw|live-video)\.net$/.exec(name)?.[1] ??
    /^video-weaver\.([^.]+)\.hls\.ttvnw\.net$/.exec(name)?.[1];
  return Boolean(region && label.test(region));
}

export function streamFromUrl(url: URL) {
  if (url.origin !== 'https://usher.ttvnw.net' || url.username || url.password) return;
  const id = /^\/(?:api\/(?:v2\/)?)?channel\/hls\/(\w{1,25})\.m3u8$/i.exec(url.pathname)?.[1];
  if (!id) return;
  const pbp =
    url.searchParams.get('player_type') === 'picture-by-picture' ||
    url.search.includes('picture-by-picture');
  return { id: id.toLowerCase(), pbp };
}

export function isMediaHost(url: URL) {
  return (
    url.protocol === 'https:' &&
    !url.port &&
    !url.username &&
    !url.password &&
    /(?:^|\.)(?:ttvnw\.net|live-video\.net|twitchcdn\.net|cloudfront\.net)$/i.test(url.hostname)
  );
}

export function playlistKey(url: URL) {
  if (url.pathname.startsWith('/v1/playlist/')) return url.origin + url.pathname;
  const key = new URL(url);
  for (const p of ['_HLS_msn', '_HLS_part', '_HLS_skip']) key.searchParams.delete(p);
  key.hash = '';
  return key.href;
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
    const codecs = /CODECS="([^"]+)"/
      .exec(line)?.[1]
      ?.toLowerCase()
      .split(/\s*,\s*/);
    const video = codecs?.find((entry) => /^(?:avc[13]|hev1|hvc1|av01|vp09)\b/.test(entry));
    const codec = (video ?? codecs?.[0] ?? '').split('.')[0]!;
    result.push({
      url: url.href,
      codec: codec.replace(/^(hev1|hvc1)$/, 'hevc').replace(/^avc[13]$/, 'avc'),
      height: Number(/RESOLUTION=\d+x(\d+)/.exec(line)?.[1] ?? 0),
      fps: Number(/FRAME-RATE=([\d.]+)/.exec(line)?.[1] ?? 0),
      group: /(?:STABLE-VARIANT-ID|VIDEO|IVS-NAME)="([^"]+)"/.exec(line)?.[1] ?? '',
    });
  }
  return result;
}

export function closestVariant(options: Variant[], target: Variant) {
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

function attr(line: string, name: string): string {
  const marker = name + '="';
  const start = line.indexOf(marker);
  if (start < 0) return '';
  const valueStart = start + marker.length;
  const end = line.indexOf('"', valueStart);
  return end < 0 ? '' : line.slice(valueStart, end);
}

function numberAttr(line: string, name: string): number {
  const match = new RegExp(`[:,]${name}=([0-9.]+)`).exec(line);
  return match ? parseFloat(match[1]!) : NaN;
}

const titleAdPattern = /(?:Amazon\||stitched(?:-ad)?\b|^DCM,)/i;
const uriAdPattern = /\/(?:adsquared|stitched(?:-ad)?|_404|processing)(?:\/|\b)/i;

export function isStitchedMarker(line: string): boolean {
  if (!line.startsWith('#EXT-X-DATERANGE:')) return false;
  const cls = attr(line, 'CLASS');
  const id = attr(line, 'ID');
  return cls.startsWith('twitch-stitched') || id.startsWith('stitched-ad');
}

export function isAdDaterange(line: string): boolean {
  if (line.startsWith('#EXT-X-CUE-OUT') || line.startsWith('#EXT-X-CUE-IN')) return true;
  if (line.startsWith('#EXT-X-TWITCH-AD')) return true;
  if (!line.startsWith('#EXT-X-DATERANGE:')) return false;
  const cls = attr(line, 'CLASS');
  const id = attr(line, 'ID');
  return (
    cls === 'twitch-stitched-ad' ||
    cls === 'twitch-maf-ad' ||
    cls.startsWith('twitch-stitched') ||
    cls.startsWith('twitch-ad') ||
    id.startsWith('stitched-ad') ||
    line.includes('X-TV-TWITCH-AD-') ||
    line.includes('SCTE35-OUT')
  );
}

interface ParsedSegment {
  extinfLine: number;
  uriLine: number;
  title: string;
  duration: number;
  time?: number;
  mapUri?: string;
}

function parseSegments(lines: string[]): ParsedSegment[] {
  const segments: ParsedSegment[] = [];
  let pendingExtinf = -1;
  let pendingTitle = '';
  let pendingDuration = 0;
  let pendingTime: number | undefined;
  let currentMap: string | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;
    if (line.startsWith('#EXT-X-MAP:')) {
      currentMap = /URI="([^"]+)"/.exec(line)?.[1];
      continue;
    }
    if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) {
      const parsed = Date.parse(line.slice('#EXT-X-PROGRAM-DATE-TIME:'.length));
      if (!Number.isNaN(parsed)) pendingTime = parsed;
      continue;
    }
    if (line.startsWith('#EXTINF:')) {
      const rest = line.slice('#EXTINF:'.length);
      const comma = rest.indexOf(',');
      pendingExtinf = i;
      pendingDuration = parseFloat(comma >= 0 ? rest.slice(0, comma) : rest) || 0;
      pendingTitle = comma >= 0 ? rest.slice(comma + 1).trim() : '';
      continue;
    }
    if (!line.startsWith('#') && pendingExtinf >= 0) {
      segments.push({
        extinfLine: pendingExtinf,
        uriLine: i,
        title: pendingTitle,
        duration: pendingDuration,
        time: pendingTime,
        mapUri: currentMap,
      });
      if (pendingTime !== undefined && pendingDuration > 0) {
        pendingTime += pendingDuration * 1000;
      }
      pendingExtinf = -1;
      pendingTitle = '';
      pendingDuration = 0;
    }
  }
  return segments;
}

export function detectAds(body: string): AdDetection {
  const lines = body.split(/\r?\n/);
  const trimmed = lines.map((l) => l.trim());
  const stitched = trimmed.some(isStitchedMarker);
  const segments = parseSegments(trimmed);

  const ranges: { start: number; end: number }[] = [];
  const sources: { start: number; value: string }[] = [];
  if (stitched) {
    for (const line of trimmed) {
      if (!line.startsWith('#EXT-X-DATERANGE:')) continue;
      const start = Date.parse(attr(line, 'START-DATE'));
      if (Number.isNaN(start)) continue;
      const duration = numberAttr(line, 'DURATION');
      if (isStitchedMarker(line) && duration > 0) {
        ranges.push({ start, end: start + duration * 1000 });
      }
      if (attr(line, 'CLASS') === 'twitch-stream-source') {
        sources.push({ start, value: attr(line, 'X-TV-TWITCH-STREAM-SOURCE') });
      }
    }
    sources.sort((a, b) => a.start - b.start);
  }

  const adSegments: number[] = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    const uri = trimmed[seg.uriLine]!;
    let isAd = titleAdPattern.test(seg.title) || uriAdPattern.test(uri);
    if (!isAd && stitched) {
      if (seg.title && seg.title.toLowerCase() !== 'live') {
        isAd = true;
      } else if (seg.time !== undefined) {
        const end = seg.time + seg.duration * 1000;
        if (
          ranges.some(
            (r) => Math.min(end, r.end) - Math.max(seg.time!, r.start) > seg.duration * 500,
          )
        ) {
          isAd = true;
        } else {
          let activeSource: string | undefined;
          for (const s of sources) {
            if (s.start <= seg.time) activeSource = s.value;
          }
          if (activeSource && activeSource !== 'live') isAd = true;
        }
      }
    }
    if (isAd) adSegments.push(i);
  }

  if (adSegments.length > 0) return { kind: 'ssai', adSegments, stitched };
  if (trimmed.some(isAdDaterange)) return { kind: 'marked_live', adSegments, stitched };
  return { kind: 'none', adSegments, stitched: false };
}

export function hasAds(body: string): boolean {
  const result = detectAds(body);
  return result.kind !== 'none';
}

export function isCleanBackup(body: string): boolean {
  const result = detectAds(body);
  return result.kind !== 'ssai' && !result.stitched;
}

export function stripAdMarkers(
  body: string,
  onBlankUri?: (uri: string) => void,
  base?: string,
): string {
  const lines = body.split(/\r?\n/);
  const out: string[] = [];
  let afterStitchedEnd = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const line = raw.trim();
    if (isStitchedMarker(line)) {
      afterStitchedEnd = true;
      continue;
    }
    if (isAdDaterange(line)) continue;
    if (
      afterStitchedEnd &&
      (line.startsWith('#EXT-X-TWITCH-PREFETCH:') ||
        line.startsWith('#EXT-X-PART:') ||
        line.startsWith('#EXT-X-PRELOAD-HINT:'))
    ) {
      if (onBlankUri && base) {
        const uri = line.startsWith('#EXT-X-TWITCH-PREFETCH:')
          ? line.slice('#EXT-X-TWITCH-PREFETCH:'.length).trim()
          : /URI="([^"]+)"/.exec(line)?.[1];
        if (uri && URL.canParse(uri, base)) {
          const resolved = new URL(uri, base);
          if (isMediaHost(resolved)) onBlankUri(resolved.href);
        }
      }
      continue;
    }
    if (line.startsWith('#EXTINF:')) afterStitchedEnd = false;
    out.push(raw);
  }
  return out.join('\n');
}

// Last-resort cleanup when no live backup or archive is available yet:
// keeps playlist structure valid, strips ad markers and prefetch/part hints,
// and registers ad segment URIs (and ad-only EXT-X-MAP URIs) to be answered with BLANK_MP4.
export function blankAdSegments(
  body: string,
  base: string,
  onBlankUri: (uri: string) => void,
): string {
  const detection = detectAds(body);
  if (detection.kind === 'none') return body;
  if (detection.kind === 'marked_live') return stripAdMarkers(body, onBlankUri, base);

  const lines = body.split(/\r?\n/);
  const trimmed = lines.map((l) => l.trim());
  const segments = parseSegments(trimmed);
  const adSet = new Set(detection.adSegments);
  const liveMaps = new Set<string>();
  const adMaps = new Set<string>();
  const adUriLines = new Set<number>();

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    const rawUri = trimmed[seg.uriLine]!;
    if (adSet.has(i)) {
      adUriLines.add(seg.uriLine);
      if (URL.canParse(rawUri, base)) {
        const resolved = new URL(rawUri, base);
        if (isMediaHost(resolved)) onBlankUri(resolved.href);
      }
      if (seg.mapUri) adMaps.add(seg.mapUri);
    } else if (seg.mapUri) {
      liveMaps.add(seg.mapUri);
    }
  }

  for (const mapUri of adMaps) {
    if (!liveMaps.has(mapUri) && URL.canParse(mapUri, base)) {
      const resolved = new URL(mapUri, base);
      if (isMediaHost(resolved)) onBlankUri(resolved.href);
    }
  }

  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const line = trimmed[i]!;
    if (isAdDaterange(line)) continue;
    if (
      line.startsWith('#EXT-X-TWITCH-PREFETCH:') ||
      line.startsWith('#EXT-X-PART:') ||
      line.startsWith('#EXT-X-PRELOAD-HINT:')
    ) {
      const uri = line.startsWith('#EXT-X-TWITCH-PREFETCH:')
        ? line.slice('#EXT-X-TWITCH-PREFETCH:'.length).trim()
        : /URI="([^"]+)"/.exec(line)?.[1];
      if (uri && URL.canParse(uri, base)) {
        const resolved = new URL(uri, base);
        if (isMediaHost(resolved)) onBlankUri(resolved.href);
      }
      continue;
    }
    if (adUriLines.has(i) && URL.canParse(line, base)) {
      const resolved = new URL(line, base);
      if (isMediaHost(resolved)) {
        out.push(resolved.href);
        continue;
      }
    }
    out.push(raw);
  }
  return out.join('\n');
}

// A new playback session can start at media sequence zero even hours into a stream.
// Use Twitch's shared live sequence to stay on the player's original timeline.
export function alignLive(body: string, timeline: { offset?: number }, switching: boolean) {
  const media = /^#EXT-X-MEDIA-SEQUENCE:(\d+)/m.exec(body);
  const live = /^#EXT-X-TWITCH-LIVE-SEQUENCE:(\d+)/m.exec(body);
  if (!media || !live || body.includes('#EXT-X-KEY:')) return body;
  const nativeOffset = Number(media[1]) - Number(live[1]);
  timeline.offset ??= nativeOffset;
  if (!switching || timeline.offset === nativeOffset) return body;
  const sequence = Number(live[1]) + timeline.offset;
  if (!Number.isSafeInteger(sequence) || sequence < 0) return body;
  return body.replace(media[0], '#EXT-X-MEDIA-SEQUENCE:' + sequence);
}

export function resolveMedia(body: string, base: string) {
  if (
    !body.startsWith('#EXTM3U') ||
    !isCleanBackup(body) ||
    !/^#EXTINF:[\d.]+,/m.test(body) ||
    body.includes('#EXT-X-GAP') ||
    body.includes('#EXT-X-STREAM-INF:')
  )
    return;
  let segments = 0;
  let awaitingSegment = false;
  function absolute(value: string) {
    const url = new URL(value, base);
    if (!isMediaHost(url)) throw new Error('Unexpected media host');
    return url.href;
  }
  const output: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) {
      output.push(line);
      continue;
    }
    if (isAdDaterange(trimmed)) continue;
    if (!trimmed.startsWith('#')) {
      if (!awaitingSegment) throw new Error('Unexpected segment');
      awaitingSegment = false;
      segments++;
      output.push(absolute(trimmed));
      continue;
    }
    if (trimmed.startsWith('#EXTINF:')) {
      if (awaitingSegment || !(parseFloat(trimmed.slice(8)) > 0))
        throw new Error('Invalid segment duration');
      awaitingSegment = true;
    }
    const prefix = '#EXT-X-TWITCH-PREFETCH:';
    if (trimmed.startsWith(prefix)) {
      output.push(prefix + absolute(trimmed.slice(prefix.length).trim()));
      continue;
    }
    output.push(
      line.replace(/\bURI="([^"]+)"/g, (_, uri: string) => 'URI="' + absolute(uri) + '"'),
    );
  }
  if (segments && !awaitingSegment) return output.join('\n');
}

const ARCHIVE_SEGMENT_TAGS = [
  '#EXTINF:',
  '#EXT-X-PROGRAM-DATE-TIME:',
  '#EXT-X-DISCONTINUITY',
  '#EXT-X-BYTERANGE:',
  '#EXT-X-DATERANGE:',
  '#EXT-X-KEY:',
  '#EXT-X-GAP',
  '#EXT-X-BITRATE:',
];

// Converts a RECORDING live archive VOD EVENT playlist (index-dvr.m3u8) into a rolling
// live window of the newest segments with monotonic media sequence numbering.
export function archiveWindow(
  body: string,
  base: string,
  baseNumber: number | null,
  nextNumber: number,
  newestNumber: number | null = null,
  windowSize = 2,
): { text: string; base: number; newest: number } | undefined {
  if (!body.startsWith('#EXTM3U') || body.includes('#EXT-X-STREAM-INF:') || !isCleanBackup(body))
    return;
  const header: string[] = [];
  const segments: { lines: string[]; uri: string; map?: string; elapsed: number }[] = [];
  let pending: string[] = [];
  let currentMap: string | undefined;
  let started = false;
  let elapsed = 0;
  let duration = 0;

  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line === '#EXT-X-ENDLIST') continue;
    if (!line.startsWith('#')) {
      if (!URL.canParse(line, base)) return;
      const resolved = new URL(line, base);
      if (!isMediaHost(resolved)) return;
      segments.push({ lines: pending, uri: resolved.href, map: currentMap, elapsed });
      elapsed += duration;
      duration = 0;
      pending = [];
      started = true;
      continue;
    }
    if (line.startsWith('#EXT-X-MAP:')) {
      const resolvedMap = line.replace(/\bURI="([^"]+)"/g, (_, uri: string) => {
        const u = new URL(uri, base);
        if (!isMediaHost(u)) throw new Error('Unexpected media host');
        return 'URI="' + u.href + '"';
      });
      currentMap = resolvedMap;
      started = true;
      continue;
    }
    if (!started && line.startsWith('#EXT-X-TWITCH-ELAPSED-SECS:')) {
      elapsed = Number(line.slice('#EXT-X-TWITCH-ELAPSED-SECS:'.length)) || 0;
    }
    if (line.startsWith('#EXTINF:')) duration = parseFloat(line.slice('#EXTINF:'.length)) || 0;
    if (ARCHIVE_SEGMENT_TAGS.some((tag) => line.startsWith(tag))) started = true;
    (started ? pending : header).push(raw);
  }
  if (!segments.length) return;

  const last = segments.length - 1;
  let first = Math.max(0, segments.length - windowSize);
  if (baseNumber !== null && newestNumber !== null) {
    first = Math.max(0, Math.min(first, newestNumber + 1 - baseNumber));
  }
  const numbering = baseNumber ?? nextNumber - first;
  if (!Number.isSafeInteger(numbering + first) || numbering + first < 0) return;

  const out: string[] = [];
  let wroteSequence = false;
  for (const raw of header) {
    const line = raw.trim();
    if (line.startsWith('#EXT-X-PLAYLIST-TYPE:')) continue;
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      out.push('#EXT-X-MEDIA-SEQUENCE:' + (numbering + first));
      wroteSequence = true;
    } else if (line.startsWith('#EXT-X-TWITCH-ELAPSED-SECS:')) {
      out.push('#EXT-X-TWITCH-ELAPSED-SECS:' + segments[first]!.elapsed.toFixed(3));
    } else {
      out.push(raw);
    }
  }
  if (!wroteSequence) {
    out.splice(Math.min(1, out.length), 0, '#EXT-X-MEDIA-SEQUENCE:' + (numbering + first));
  }

  let writtenMap: string | undefined;
  for (const seg of segments.slice(first)) {
    if (seg.map && seg.map !== writtenMap) {
      out.push(seg.map);
      writtenMap = seg.map;
    }
    out.push(...seg.lines, seg.uri);
  }
  return { text: out.join('\n') + '\n', base: numbering, newest: numbering + last };
}
