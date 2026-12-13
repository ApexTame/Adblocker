import type { Activity, BlockSource } from '../activity.ts';
import type { BackupPool } from './backups.ts';
import {
  alignLive,
  archiveWindow,
  blankAdSegments,
  detectAds,
  isCleanBackup,
  resolveMedia,
  stripAdMarkers,
  type Variant,
} from './hls.ts';

function lastSequence(text: string): number | undefined {
  const first = /^#EXT-X-MEDIA-SEQUENCE:(\d+)/m.exec(text);
  const count = text.match(/^#EXTINF:/gm)?.length;
  if (first && count) return Number(first[1]) + count - 1;
}

export interface RecoveryOptions {
  request: typeof fetch;
  channel: string;
  target: Variant;
  pool: BackupPool;
  onBlankUri: (uri: string) => void;
  onActivity?: (event: Activity) => void;
}

// Per-rendition playlist recovery state machine.
// Preserves continuous sequence numbering across ad breaks, switches seamlessly
// through HD backups -> live archive -> blank-segment fallback, and keeps clean
// gaps between consecutive commercials from dropping protection prematurely.
export function recovery({
  request,
  channel,
  target,
  pool,
  onBlankUri,
  onActivity,
}: RecoveryOptions) {
  const timeline: { offset?: number } = {};
  let activeBackup: Variant | undefined;
  let archiveState: { base: number; newest: number } | undefined;
  let lastAd = 0;
  let cleanCount = 0;
  let active = false;
  let generation = 0;
  let changed = false;
  let lastSeq: number | undefined;
  let advancedAt = 0;

  async function pollVariant(variant: Variant, signal: AbortSignal) {
    try {
      const response = await request(variant.url, {
        signal,
        credentials: 'omit',
        cache: 'no-store',
      });
      if (!response.ok) return;
      const body = await response.text();
      if (!body || body.includes('#EXT-X-ENDLIST') || !isCleanBackup(body)) return;
      const clean = resolveMedia(body, variant.url);
      if (!clean) return;
      const aligned = alignLive(clean, timeline, true);
      const end = lastSequence(aligned);
      if (
        lastSeq !== undefined &&
        end !== undefined &&
        (end < lastSeq || (end === lastSeq && Date.now() - advancedAt >= 4500))
      ) {
        return;
      }
      return aligned;
    } catch {
      return;
    }
  }

  function recordOutput(text: string, source?: BlockSource, quality?: string) {
    const now = Date.now();
    const end = lastSequence(text);
    if (end !== undefined) {
      if (lastSeq !== end) advancedAt = now;
      lastSeq = end;
    }
    if (source) {
      changed = true;
      active = true;
      onActivity?.({ id: channel, state: 'blocking', source, ...(quality ? { quality } : {}) });
    }
  }

  function qualityTag(variant?: Variant): string {
    if (!variant?.height) return 'HD';
    return variant.height >= 720 ? 'HD' : `${variant.height}p`;
  }

  return async (body: string, playlistUrl: string, signal?: AbortSignal | null) => {
    const current = ++generation;
    const native = alignLive(body, timeline, changed);
    const detection = detectAds(body);
    const now = Date.now();

    if (detection.kind === 'none') {
      const end = lastSequence(native);
      if (end !== undefined) {
        if (lastSeq !== end) advancedAt = now;
        lastSeq = end;
      }
      if (++cleanCount >= 3 && now - lastAd >= 6000) {
        activeBackup = undefined;
        archiveState = undefined;
        if (active) onActivity?.({ id: channel, state: 'idle' });
        active = false;
      }
      return native;
    }

    if (detection.kind === 'marked_live') {
      // Ad metadata over live segments (CSAI or pre-announced break): strip ad markers
      // and trailing ad prefetch/part lines without swapping away from live video.
      const cleaned = stripAdMarkers(native, onBlankUri, playlistUrl);
      if (detection.stitched) {
        lastAd = now;
        cleanCount = 0;
        pool.prewarm();
        recordOutput(cleaned, 'csai');
      } else {
        const end = lastSequence(cleaned);
        if (end !== undefined) {
          if (lastSeq !== end) advancedAt = now;
          lastSeq = end;
        }
      }
      return cleaned;
    }

    // SSAI ad break detected.
    lastAd = now;
    cleanCount = 0;

    const deadline = AbortSignal.timeout(2800);
    const limited = signal ? AbortSignal.any([signal, deadline]) : deadline;

    // 1. Fast path: reuse currently working backup rendition.
    if (activeBackup) {
      const text = await pollVariant(activeBackup, limited);
      signal?.throwIfAborted();
      if (text && current === generation) {
        archiveState = undefined;
        recordOutput(text, 'backup', qualityTag(activeBackup));
        return text;
      }
      if (current === generation) activeBackup = undefined;
    }

    // 2. Probe backup stream chain (HD Android/iOS/web -> PbP/autoplay -> anon).
    if (!limited.aborted && current === generation) {
      const found = await pool.fetchCleanBackup(target, limited);
      signal?.throwIfAborted();
      if (found && current === generation) {
        const clean = resolveMedia(found.body, found.variant.url);
        if (clean) {
          const aligned = alignLive(clean, timeline, true);
          const end = lastSequence(aligned);
          const acceptable =
            lastSeq === undefined ||
            end === undefined ||
            end > lastSeq ||
            (end === lastSeq && Date.now() - advancedAt < 4500);
          if (acceptable) {
            activeBackup = found.variant;
            archiveState = undefined;
            recordOutput(aligned, 'backup', qualityTag(found.variant));
            return aligned;
          }
        }
      }
    }

    // 3. Live archive fallback (RECORDING VOD at matching HD quality & codec).
    if (!limited.aborted && current === generation) {
      const archive = await pool.fetchArchivePlaylist(target, limited);
      signal?.throwIfAborted();
      if (archive && current === generation) {
        const nextSeq = (lastSeq ?? lastSequence(native) ?? 0) + 1;
        const windowed = archiveWindow(
          archive.body,
          archive.url,
          archiveState?.base ?? null,
          nextSeq,
          archiveState?.newest ?? null,
        );
        if (windowed) {
          archiveState = { base: windowed.base, newest: windowed.newest };
          recordOutput(windowed.text, 'archive', 'Archive');
          return windowed.text;
        }
      }
    }

    signal?.throwIfAborted();

    // 4. Last-resort fallback: blank ad segment URIs so zero commercials ever render.
    const blanked = blankAdSegments(native, playlistUrl, onBlankUri);
    if (current === generation) {
      recordOutput(blanked, 'blank');
    }
    return blanked;
  };
}
