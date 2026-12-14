import type { Activity, BlockSource } from '../../../shared/types.ts';
import { isHdQuality, type BackupPool, type BackupResult } from './backups.ts';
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

const RECOVERY_DEADLINE_MS = 3200;
const HD_UPGRADE_INTERVAL_MS = 3000;
const HD_UPGRADE_DEADLINE_MS = 1400;

function lastSequence(text: string): number | undefined {
  const first = /^#EXT-X-MEDIA-SEQUENCE:(\d+)/m.exec(text);
  const count = text.match(/^#EXTINF:/gm)?.length;
  if (first && count) return Number(first[1]) + count - 1;
}

function qualityTag(variant?: Variant): string {
  if (!variant?.height) return 'HD';
  return variant.height >= 720 ? 'HD' : `${variant.height}p`;
}

export interface RecoveryOptions {
  request: typeof fetch;
  channel: string;
  target: Variant;
  pool: BackupPool;
  onBlankUri: (uri: string) => void;
  onActivity?: ((event: Activity) => void) | undefined;
}

// Per-rendition playlist recovery state machine.
// Preserves continuous sequence numbering across ad breaks, strictly prioritizes
// HD backups -> HD live archive -> low-res bridge (with automatic HD upgrade) ->
// blank-segment fallback, and keeps clean gaps between commercials protected.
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
  let lastHdUpgradeAt = 0;

  function isAdvancing(aligned: string): boolean {
    const end = lastSequence(aligned);
    return (
      lastSeq === undefined ||
      end === undefined ||
      end > lastSeq ||
      (end === lastSeq && Date.now() - advancedAt < 4500)
    );
  }

  async function pollVariant(variant: Variant, signal: AbortSignal): Promise<string | undefined> {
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
      if (!isAdvancing(aligned)) return;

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

  function acceptBackup(found: BackupResult): string | undefined {
    const clean = resolveMedia(found.body, found.variant.url);
    if (!clean) return;

    const aligned = alignLive(clean, timeline, true);
    if (!isAdvancing(aligned)) return;

    activeBackup = found.variant;
    archiveState = undefined;
    recordOutput(aligned, 'backup', qualityTag(found.variant));
    return aligned;
  }

  async function tryArchive(
    native: string,
    limited: AbortSignal,
    current: number,
    signal?: AbortSignal | null,
  ): Promise<string | undefined> {
    if (limited.aborted || current !== generation) return;

    const archive = await pool.fetchArchivePlaylist(target, limited);
    signal?.throwIfAborted();
    if (!archive || current !== generation) return;

    const nextSeq = (lastSeq ?? lastSequence(native) ?? 0) + 1;
    const windowed = archiveWindow(
      archive.body,
      archive.url,
      archiveState?.base ?? null,
      nextSeq,
      archiveState?.newest ?? null,
    );
    if (!windowed) return;

    archiveState = { base: windowed.base, newest: windowed.newest };
    activeBackup = undefined;
    recordOutput(windowed.text, 'archive', 'Archive');
    return windowed.text;
  }

  async function tryUpgradeToHd(
    native: string,
    current: number,
    signal?: AbortSignal | null,
  ): Promise<string | undefined> {
    const now = Date.now();
    if (now - lastHdUpgradeAt < HD_UPGRADE_INTERVAL_MS) return;
    lastHdUpgradeAt = now;

    const deadline = AbortSignal.timeout(HD_UPGRADE_DEADLINE_MS);
    const limited = signal ? AbortSignal.any([signal, deadline]) : deadline;

    const hdFound = await pool.fetchCleanBackup(target, limited, {
      tier: 'hd',
      forceFresh: true,
    });
    signal?.throwIfAborted();

    if (hdFound && current === generation) {
      const upgraded = acceptBackup(hdFound);
      if (upgraded) return upgraded;
    }

    return tryArchive(native, limited, current, signal);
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

      if (detection.stitched || detection.activeMarker) {
        lastAd = now;
        cleanCount = 0;
        pool.prewarm();
        recordOutput(cleaned, 'csai', qualityTag(target));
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

    const deadline = AbortSignal.timeout(RECOVERY_DEADLINE_MS);
    const limited = signal ? AbortSignal.any([signal, deadline]) : deadline;

    // 1. If we previously dropped to a low-res bridge backup while watching HD,
    // periodically probe fresh HD sessions / HD archive to upgrade seamlessly.
    if (activeBackup && !isHdQuality(activeBackup, target)) {
      const upgraded = await tryUpgradeToHd(native, current, signal);
      if (upgraded) return upgraded;
    }

    // 2. Fast path: reuse currently working backup rendition.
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

    // 3. Probe all HD live backup sessions (authenticated + fresh anonymous HD) first.
    if (!limited.aborted && current === generation) {
      const hdFound = await pool.fetchCleanBackup(target, limited, { tier: 'hd' });
      signal?.throwIfAborted();

      if (hdFound && current === generation) {
        const accepted = acceptBackup(hdFound);
        if (accepted) return accepted;
      }
    }

    // 4. HD live archive fallback (RECORDING VOD at matching HD quality & codec)
    // before ever stepping down to a low-resolution stream.
    const archived = await tryArchive(native, limited, current, signal);
    if (archived) return archived;

    // 5. Low-resolution emergency bridge (picture-by-picture / autoplay).
    // Will automatically try to upgrade back to HD on subsequent polls.
    if (!limited.aborted && current === generation) {
      const fallbackFound = await pool.fetchCleanBackup(target, limited, { tier: 'fallback' });
      signal?.throwIfAborted();

      if (fallbackFound && current === generation) {
        lastHdUpgradeAt = Date.now();
        const accepted = acceptBackup(fallbackFound);
        if (accepted) return accepted;
      }
    }

    signal?.throwIfAborted();

    // 6. Last-resort fallback: blank ad segment URIs so zero commercials ever render.
    const blanked = blankAdSegments(native, playlistUrl, onBlankUri);
    if (current === generation) {
      recordOutput(blanked, 'blank');
    }

    return blanked;
  };
}
