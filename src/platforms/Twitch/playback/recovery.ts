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
  type BlankUriRegistrar,
  type Variant,
} from './hls.ts';

const RECOVERY_DEADLINE_MS = 3800;
const HD_PROBE_DEADLINE_MS = 1600;
const HD_UPGRADE_INTERVAL_MS = 8000;
const HD_UPGRADE_DEADLINE_MS = 1800;
const HD_UPGRADE_MAX_AGE_MS = 3000;
const ADVANCE_STALL_MS = 4500;

function lastSequence(text: string): number | undefined {
  const first = /^#EXT-X-MEDIA-SEQUENCE:(\d+)/m.exec(text);
  const count = text.match(/^#EXTINF:/gm)?.length;
  if (first && count) return Number(first[1]) + count - 1;
}

function qualityTag(variant?: Variant): string {
  if (!variant?.height) return 'HD';
  return variant.height >= 720 ? 'HD' : `${variant.height}p`;
}

type PendingHdUpgrade =
  | { kind: 'backup'; result: BackupResult; fetchedAt: number }
  | {
      kind: 'archive';
      archive: { url: string; body: string; variant: Variant };
      fetchedAt: number;
    };

export interface RecoveryOptions {
  request: typeof fetch;
  channel: string;
  target: Variant;
  pool: BackupPool;
  onBlankUri: BlankUriRegistrar;
  onActivity?: ((event: Activity) => void) | undefined;
}

// Per-rendition playlist recovery state machine.
// Preserves continuous sequence numbering across ad breaks, strictly prioritizes
// HD backups -> HD live archive -> low-res bridge (with non-blocking HD upgrade) ->
// format-matched blank fallback, and keeps clean gaps between commercials protected.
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
  let breakEpoch = 0;
  let changed = false;
  let lastSeq: number | undefined;
  let advancedAt = 0;
  let lastHdUpgradeAt = 0;
  let pendingHdUpgrade: PendingHdUpgrade | undefined;
  let inflightHdUpgrade: Promise<PendingHdUpgrade | undefined> | undefined;

  function clearBreakState() {
    breakEpoch++;
    activeBackup = undefined;
    archiveState = undefined;
    pendingHdUpgrade = undefined;
    if (active) onActivity?.({ id: channel, state: 'idle' });
    active = false;
  }

  function isAdvancing(aligned: string): boolean {
    const end = lastSequence(aligned);
    return (
      lastSeq === undefined ||
      end === undefined ||
      end > lastSeq ||
      (end === lastSeq && Date.now() - advancedAt < ADVANCE_STALL_MS)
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

  function acceptArchive(
    native: string,
    archive: { url: string; body: string; variant: Variant },
  ): string | undefined {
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

  function applyPendingUpgrade(native: string, upgrade: PendingHdUpgrade): string | undefined {
    if (Date.now() - upgrade.fetchedAt > HD_UPGRADE_MAX_AGE_MS) return;
    if (upgrade.kind === 'backup') return acceptBackup(upgrade.result);
    return acceptArchive(native, upgrade.archive);
  }

  // Runs HD upgrade probes concurrently without blocking active low-res bridge polls,
  // preventing the 1.4s stalls that previously caused working 360p/480p backups to drop.
  function startHdUpgradeProbe(): Promise<PendingHdUpgrade | undefined> | undefined {
    const now = Date.now();
    if (inflightHdUpgrade || now - lastHdUpgradeAt < HD_UPGRADE_INTERVAL_MS)
      return inflightHdUpgrade;
    lastHdUpgradeAt = now;

    const epoch = breakEpoch;
    const budget = AbortSignal.timeout(HD_UPGRADE_DEADLINE_MS);
    const task = (async (): Promise<PendingHdUpgrade | undefined> => {
      const [hdFound, archive] = await Promise.all([
        pool
          .fetchCleanBackup(target, budget, { tier: 'hd', forceFresh: true })
          .catch(() => undefined),
        pool.fetchArchivePlaylist(target, budget).catch(() => undefined),
      ]);

      if (!active || epoch !== breakEpoch) return undefined;

      const resolved: PendingHdUpgrade | undefined = hdFound
        ? { kind: 'backup', result: hdFound, fetchedAt: Date.now() }
        : archive
          ? { kind: 'archive', archive, fetchedAt: Date.now() }
          : undefined;

      if (resolved) pendingHdUpgrade = resolved;
      return resolved;
    })().finally(() => {
      if (inflightHdUpgrade === task) inflightHdUpgrade = undefined;
    });

    inflightHdUpgrade = task;
    return task;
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
        clearBreakState();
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

    // Once the ad break has ended and clean live segments are trailing in the rolling
    // window, trim the stale leading ad segments immediately instead of staying in
    // backup/blank mode for another 30+ seconds while old ad segments scroll off.
    if (
      detection.trailingLiveOnly &&
      ((!activeBackup && !archiveState) || detection.liveSegments >= 2)
    ) {
      const trimmed = blankAdSegments(native, playlistUrl, onBlankUri);
      const end = lastSequence(trimmed);
      if (end !== undefined) {
        if (lastSeq !== end) advancedAt = now;
        lastSeq = end;
      }
      if (++cleanCount >= 2) {
        clearBreakState();
      }
      return trimmed;
    }

    // SSAI ad break detected.
    lastAd = now;
    cleanCount = 0;

    const deadline = AbortSignal.timeout(RECOVERY_DEADLINE_MS);
    const limited = signal ? AbortSignal.any([signal, deadline]) : deadline;

    // 1. Fast path: reuse a working backup rendition; if it is a low-res bridge,
    // promote any ready HD upgrade immediately and probe for HD in the background
    // without stalling the active bridge poll.
    if (activeBackup) {
      if (!isHdQuality(activeBackup, target)) {
        if (pendingHdUpgrade) {
          const ready = pendingHdUpgrade;
          pendingHdUpgrade = undefined;
          const upgraded = applyPendingUpgrade(native, ready);
          if (upgraded) return upgraded;
        }

        const upgradeTask = startHdUpgradeProbe();
        const text = await pollVariant(activeBackup, limited);
        signal?.throwIfAborted();

        // If the background HD probe already resolved before or alongside the bridge poll,
        // promote immediately; otherwise return the bridge playlist without waiting.
        if (upgradeTask && pendingHdUpgrade && current === generation) {
          const ready = pendingHdUpgrade;
          pendingHdUpgrade = undefined;
          const upgraded = applyPendingUpgrade(native, ready);
          if (upgraded) return upgraded;
        }

        if (text && current === generation) {
          archiveState = undefined;
          recordOutput(text, 'backup', qualityTag(activeBackup));
          return text;
        }

        if (current === generation) activeBackup = undefined;
      } else {
        const text = await pollVariant(activeBackup, limited);
        signal?.throwIfAborted();

        if (text && current === generation) {
          archiveState = undefined;
          recordOutput(text, 'backup', qualityTag(activeBackup));
          return text;
        }

        if (current === generation) activeBackup = undefined;
      }
    }

    // 2. Cold start / failover: probe HD live backups and HD live archive concurrently
    // within a bounded budget so forced-preroll channels always leave a full 2.2s window
    // for the low-res emergency bridge without wasting bridge calls when HD succeeds.
    if (!limited.aborted && current === generation) {
      const hdBudget = AbortSignal.any([limited, AbortSignal.timeout(HD_PROBE_DEADLINE_MS)]);
      const [hdFound, archive] = await Promise.all([
        pool.fetchCleanBackup(target, hdBudget, { tier: 'hd' }).catch(() => undefined),
        pool.fetchArchivePlaylist(target, hdBudget).catch(() => undefined),
      ]);
      signal?.throwIfAborted();

      if (hdFound && current === generation) {
        const accepted = acceptBackup(hdFound);
        if (accepted) return accepted;
      }

      if (archive && current === generation) {
        const accepted = acceptArchive(native, archive);
        if (accepted) return accepted;
      }

      if (!limited.aborted && current === generation) {
        const fallbackFound = await pool
          .fetchCleanBackup(target, limited, { tier: 'fallback' })
          .catch(() => undefined);
        signal?.throwIfAborted();

        if (fallbackFound && current === generation) {
          lastHdUpgradeAt = Date.now();
          const accepted = acceptBackup(fallbackFound);
          if (accepted) return accepted;
        }
      }
    }

    signal?.throwIfAborted();

    // 3. Last-resort fallback: blank ad segment URIs so zero commercials ever render.
    const blanked = blankAdSegments(native, playlistUrl, onBlankUri);
    if (current === generation) {
      recordOutput(blanked, 'blank');
    }

    return blanked;
  };
}
