import { isMediaHost } from './manifest.ts';

type AdClass = 'none' | 'marked_live' | 'ssai';

export interface AdDetection {
  kind: AdClass;
  adSegments: number[];
  stitched: boolean;
  activeMarker: boolean;
}

interface ParsedSegment {
  extinfLine: number;
  uriLine: number;
  title: string;
  duration: number;
  time: number | undefined;
  mapUri: string | undefined;
}

const TITLE_AD_PATTERN = /(?:Amazon\||stitched(?:-ad)?\b|^DCM,)/i;
const URI_AD_PATTERN = /\/(?:adsquared|stitched(?:-ad)?|_404|processing)(?:\/|\b)/i;

const HINT_PREFIXES = ['#EXT-X-TWITCH-PREFETCH:', '#EXT-X-PART:', '#EXT-X-PRELOAD-HINT:'] as const;

function quotedAttr(line: string, name: string): string {
  const marker = `${name}="`;
  const start = line.indexOf(marker);
  if (start < 0) return '';

  const valueStart = start + marker.length;
  const end = line.indexOf('"', valueStart);
  return end < 0 ? '' : line.slice(valueStart, end);
}

function numericAttr(line: string, name: string): number {
  const match = new RegExp(`[:,]${name}=([0-9.]+)`).exec(line);
  return match ? parseFloat(match[1]!) : NaN;
}

function isHintLine(line: string): boolean {
  return HINT_PREFIXES.some((prefix) => line.startsWith(prefix));
}

function extractHintUri(line: string): string | undefined {
  if (line.startsWith('#EXT-X-TWITCH-PREFETCH:')) {
    return line.slice('#EXT-X-TWITCH-PREFETCH:'.length).trim();
  }
  return /URI="([^"]+)"/.exec(line)?.[1];
}

function registerMediaUri(
  raw: string | undefined,
  base: string,
  onBlankUri: (uri: string) => void,
) {
  if (!raw || !URL.canParse(raw, base)) return;
  const resolved = new URL(raw, base);
  if (isMediaHost(resolved)) onBlankUri(resolved.href);
}

function isStitchedMarker(line: string): boolean {
  if (!line.startsWith('#EXT-X-DATERANGE:')) return false;

  const cls = quotedAttr(line, 'CLASS');
  const id = quotedAttr(line, 'ID');
  return cls.startsWith('twitch-stitched') || id.startsWith('stitched-ad');
}

function isActiveAdMarker(line: string): boolean {
  return isAdDaterange(line) && !line.startsWith('#EXT-X-CUE-IN');
}

export function isAdDaterange(line: string): boolean {
  if (line.startsWith('#EXT-X-CUE-OUT') || line.startsWith('#EXT-X-CUE-IN')) return true;
  if (line.startsWith('#EXT-X-TWITCH-AD')) return true;
  if (!line.startsWith('#EXT-X-DATERANGE:')) return false;

  const cls = quotedAttr(line, 'CLASS');
  const id = quotedAttr(line, 'ID');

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

function collectStitchedMetadata(lines: string[]) {
  const ranges: Array<{ start: number; end: number }> = [];
  const sources: Array<{ start: number; value: string }> = [];

  for (const line of lines) {
    if (!line.startsWith('#EXT-X-DATERANGE:')) continue;

    const start = Date.parse(quotedAttr(line, 'START-DATE'));
    if (Number.isNaN(start)) continue;

    const duration = numericAttr(line, 'DURATION');
    if (isStitchedMarker(line) && duration > 0) {
      ranges.push({ start, end: start + duration * 1000 });
    }

    if (quotedAttr(line, 'CLASS') === 'twitch-stream-source') {
      sources.push({ start, value: quotedAttr(line, 'X-TV-TWITCH-STREAM-SOURCE') });
    }
  }

  sources.sort((a, b) => a.start - b.start);
  return { ranges, sources };
}

export function detectAds(body: string): AdDetection {
  const trimmed = body.split(/\r?\n/).map((line) => line.trim());
  const stitched = trimmed.some(isStitchedMarker);
  const segments = parseSegments(trimmed);
  const { ranges, sources } = stitched
    ? collectStitchedMetadata(trimmed)
    : { ranges: [], sources: [] };

  const adSegments: number[] = [];

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    const uri = trimmed[seg.uriLine]!;
    let isAd = TITLE_AD_PATTERN.test(seg.title) || URI_AD_PATTERN.test(uri);

    if (!isAd && stitched) {
      if (seg.title && seg.title.toLowerCase() !== 'live') {
        isAd = true;
      } else if (seg.time !== undefined) {
        const end = seg.time + seg.duration * 1000;
        const overlapsRange = ranges.some(
          (range) =>
            Math.min(end, range.end) - Math.max(seg.time!, range.start) > seg.duration * 500,
        );

        if (overlapsRange) {
          isAd = true;
        } else {
          let activeSource: string | undefined;
          for (const source of sources) {
            if (source.start <= seg.time) activeSource = source.value;
          }
          if (activeSource && activeSource !== 'live') isAd = true;
        }
      }
    }

    if (isAd) adSegments.push(i);
  }

  const activeMarker = trimmed.some(isActiveAdMarker);
  if (adSegments.length > 0) return { kind: 'ssai', adSegments, stitched, activeMarker };
  if (trimmed.some(isAdDaterange)) {
    return { kind: 'marked_live', adSegments, stitched, activeMarker };
  }
  return { kind: 'none', adSegments, stitched: false, activeMarker: false };
}

export function hasAds(body: string): boolean {
  return detectAds(body).kind !== 'none';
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
  const output: string[] = [];
  let afterStitchedEnd = false;

  for (const raw of lines) {
    const line = raw.trim();

    if (isStitchedMarker(line)) {
      afterStitchedEnd = true;
      continue;
    }

    if (isAdDaterange(line)) continue;

    if (afterStitchedEnd && isHintLine(line)) {
      if (onBlankUri && base) {
        registerMediaUri(extractHintUri(line), base, onBlankUri);
      }
      continue;
    }

    if (line.startsWith('#EXTINF:')) {
      afterStitchedEnd = false;
    }

    output.push(raw);
  }

  return output.join('\n');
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
  const trimmed = lines.map((line) => line.trim());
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
      registerMediaUri(rawUri, base, onBlankUri);
      if (seg.mapUri) adMaps.add(seg.mapUri);
    } else if (seg.mapUri) {
      liveMaps.add(seg.mapUri);
    }
  }

  for (const mapUri of adMaps) {
    if (!liveMaps.has(mapUri)) {
      registerMediaUri(mapUri, base, onBlankUri);
    }
  }

  const output: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const line = trimmed[i]!;

    if (isAdDaterange(line)) continue;

    if (isHintLine(line)) {
      registerMediaUri(extractHintUri(line), base, onBlankUri);
      continue;
    }

    if (adUriLines.has(i) && URL.canParse(line, base)) {
      const resolved = new URL(line, base);
      if (isMediaHost(resolved)) {
        output.push(resolved.href);
        continue;
      }
    }

    output.push(raw);
  }

  return output.join('\n');
}
