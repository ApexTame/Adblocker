import {
  buildUsherUrl,
  buildVodUsherUrl,
  fetchAccessToken,
  fetchLiveArchiveId,
  fetchVodAccessToken,
  type GqlHeaders,
  type GqlTransport,
} from '../../../api/Twitch/gql.ts';
import { closestVariant, isCleanBackup, isMediaHost, variants, type Variant } from './hls.ts';

export interface BackupCandidate {
  id: string;
  playerType: string;
  platform: string;
  hd: boolean;
  anonymous?: boolean;
}

// Ordered strictly HD-first with anonymous embed/console/mobile sessions ahead of authenticated
// ones (since Twitch ties ad state to Authorization/session), before low-res fallbacks.
const BACKUP_CANDIDATES: readonly BackupCandidate[] = [
  { id: 'embed@web:anon', playerType: 'embed', platform: 'web', anonymous: true, hd: true },
  { id: 'site@ps4:anon', playerType: 'site', platform: 'ps4', anonymous: true, hd: true },
  { id: 'site@android:anon', playerType: 'site', platform: 'android', anonymous: true, hd: true },
  { id: 'site@ios:anon', playerType: 'site', platform: 'ios', anonymous: true, hd: true },
  { id: 'embed@web', playerType: 'embed', platform: 'web', hd: true },
  { id: 'site@android', playerType: 'site', platform: 'android', hd: true },
  { id: 'site@ios', playerType: 'site', platform: 'ios', hd: true },
  { id: 'site@ps5:anon', playerType: 'site', platform: 'ps5', anonymous: true, hd: true },
  { id: 'popout@web:anon', playerType: 'popout', platform: 'web', anonymous: true, hd: true },
  { id: 'popout@web', playerType: 'popout', platform: 'web', hd: true },
  { id: 'channel_home_live@web', playerType: 'channel_home_live', platform: 'web', hd: true },
  { id: 'picture-by-picture@web', playerType: 'picture-by-picture', platform: 'web', hd: false },
  { id: 'autoplay@android', playerType: 'autoplay', platform: 'android', hd: false },
  {
    id: 'autoplay@android:anon',
    playerType: 'autoplay',
    platform: 'android',
    anonymous: true,
    hd: false,
  },
];

const MASTER_TTL_MS = 10 * 60 * 1000;
const ARCHIVE_TTL_MS = 15 * 60 * 1000;
const ARCHIVE_MISS_TTL_MS = 2 * 60 * 1000;
const COOLDOWN_MS = 10_000;
const PROBE_WAVE_SIZE = 4;
const HD_MIN_HEIGHT = 720;

type BackupTier = 'all' | 'hd' | 'fallback';

interface BackupFetchOptions {
  tier?: BackupTier;
  forceFresh?: boolean;
}

export interface BackupResult {
  candidateId: string;
  variant: Variant;
  body: string;
}

export interface BackupPool {
  setMasterUrl(url: string): void;
  registerPbpMaster(body: string, url: string): void;
  prewarm(): void;
  fetchCleanBackup(
    target: Variant,
    signal?: AbortSignal | null,
    options?: BackupFetchOptions,
  ): Promise<BackupResult | undefined>;
  fetchArchivePlaylist(
    target: Variant,
    signal?: AbortSignal | null,
  ): Promise<{ url: string; body: string; variant: Variant } | undefined>;
}

export interface BackupPoolOptions {
  request: typeof fetch;
  channel: string;
  masterUrl?: string | undefined;
  getHeaders: () => GqlHeaders;
  gqlTransport?: GqlTransport | undefined;
  candidates?: readonly BackupCandidate[] | undefined;
}

export function isHdQuality(variant: Variant, target: Variant): boolean {
  if (!target.height || target.height < HD_MIN_HEIGHT) return true;
  return variant.height >= HD_MIN_HEIGHT;
}

function parseMediaVariants(body: string, url: string): Variant[] {
  return variants(body, url).filter((item) => {
    const host = new URL(item.url);
    return host.hostname !== 'usher.ttvnw.net' && isMediaHost(host);
  });
}

function pickVariant(list: Variant[], target: Variant): Variant | undefined {
  return closestVariant(list, target);
}

function pickBestResult(results: Array<BackupResult | undefined>, target: Variant) {
  const valid = results.filter((item): item is BackupResult => item !== undefined);
  if (valid.length <= 1) return valid[0];

  return valid.sort((a, b) => {
    const aHd = Number(isHdQuality(a.variant, target));
    const bHd = Number(isHdQuality(b.variant, target));
    if (bHd !== aHd) return bHd - aHd;

    const aDist = Math.abs(a.variant.height - target.height);
    const bDist = Math.abs(b.variant.height - target.height);
    if (aDist !== bDist) return aDist - bDist;

    return b.variant.height - a.variant.height || b.variant.fps - a.variant.fps;
  })[0];
}

export function createBackupPool({
  request,
  channel,
  masterUrl: initialMaster,
  getHeaders,
  gqlTransport,
  candidates = BACKUP_CANDIDATES,
}: BackupPoolOptions): BackupPool {
  let masterUrl = initialMaster;
  let pinned: string | undefined;
  let archiveCache: { variants: Variant[]; fetchedAt: number } | { missUntil: number } | undefined;
  let inflightArchive: Promise<Variant[] | undefined> | undefined;

  const masters = new Map<string, { variants: Variant[]; fetchedAt: number }>();
  const inflightMasters = new Map<string, Promise<Variant[] | undefined>>();
  const cooldowns = new Map<string, number>();

  async function fetchText(url: string, signal?: AbortSignal | null): Promise<string | undefined> {
    try {
      const response = await request(url, {
        credentials: 'omit',
        cache: 'no-store',
        signal: signal ?? null,
      });
      if (!response.ok) return;
      return await response.text();
    } catch {
      return;
    }
  }

  async function loadMaster(
    candidate: BackupCandidate,
    signal?: AbortSignal | null,
    forceFresh = false,
  ): Promise<Variant[] | undefined> {
    if (!forceFresh) {
      const cached = masters.get(candidate.id);
      if (cached && Date.now() - cached.fetchedAt < MASTER_TTL_MS && cached.variants.length) {
        return cached.variants;
      }

      const running = inflightMasters.get(candidate.id);
      if (running) return running;
    }

    const task = (async () => {
      const access = await fetchAccessToken(request, channel, candidate, getHeaders(), {
        transport: gqlTransport,
        signal,
      });
      if (!access || signal?.aborted) return;

      const url = buildUsherUrl(channel, access, masterUrl);
      const body = await fetchText(url, signal);
      if (!body?.startsWith('#EXTM3U')) return;

      const parsed = parseMediaVariants(body, url);
      if (!parsed.length) return;

      masters.set(candidate.id, { variants: parsed, fetchedAt: Date.now() });
      return parsed;
    })().finally(() => {
      inflightMasters.delete(candidate.id);
    });

    inflightMasters.set(candidate.id, task);
    return task;
  }

  async function tryCandidate(
    candidate: BackupCandidate,
    target: Variant,
    signal?: AbortSignal | null,
    options: BackupFetchOptions = {},
  ): Promise<BackupResult | undefined> {
    const list = await loadMaster(candidate, signal, options.forceFresh);
    if (!list || signal?.aborted) return;

    const match = pickVariant(list, target);
    if (!match) return;
    if (options.tier === 'hd' && !isHdQuality(match, target)) return;

    const body = await fetchText(match.url, signal);
    if (!body?.startsWith('#EXTM3U') || body.includes('#EXT-X-ENDLIST')) {
      masters.delete(candidate.id);
      return;
    }

    if (!isCleanBackup(body)) {
      cooldowns.set(candidate.id, Date.now() + COOLDOWN_MS);
      masters.delete(candidate.id);
      return;
    }

    if (candidate.hd && isHdQuality(match, target)) {
      pinned = candidate.id;
    }

    return { candidateId: candidate.id, variant: match, body };
  }

  function recordArchiveMiss(): undefined {
    archiveCache = { missUntil: Date.now() + ARCHIVE_MISS_TTL_MS };
    return undefined;
  }

  async function loadArchiveMaster(signal?: AbortSignal | null): Promise<Variant[] | undefined> {
    const now = Date.now();

    if (archiveCache) {
      if ('variants' in archiveCache && now - archiveCache.fetchedAt < ARCHIVE_TTL_MS) {
        return archiveCache.variants;
      }
      if ('missUntil' in archiveCache && now < archiveCache.missUntil) {
        return;
      }
    }

    if (inflightArchive) return inflightArchive;

    const task = (async () => {
      const headers = getHeaders();
      const gqlOpts = { transport: gqlTransport, signal };

      const vodId = await fetchLiveArchiveId(request, channel, headers, gqlOpts);
      if (!vodId || signal?.aborted) return recordArchiveMiss();

      const access = await fetchVodAccessToken(request, vodId, headers, gqlOpts);
      if (!access || signal?.aborted) return recordArchiveMiss();

      const url = buildVodUsherUrl(vodId, access, masterUrl);
      const body = await fetchText(url, signal);
      if (!body?.startsWith('#EXTM3U')) return recordArchiveMiss();

      const parsed = variants(body, url);
      if (!parsed.length) return recordArchiveMiss();

      archiveCache = { variants: parsed, fetchedAt: Date.now() };
      return parsed;
    })().finally(() => {
      inflightArchive = undefined;
    });

    inflightArchive = task;
    return task;
  }

  function hasSessionHeaders(): boolean {
    const headers = getHeaders();
    return Boolean(
      headers.Authorization ||
      headers['X-Device-Id'] ||
      headers['Device-ID'] ||
      headers['Client-Session-Id'],
    );
  }

  function orderedCandidates(tier: BackupTier = 'all', ignoreCooldown = false): BackupCandidate[] {
    const now = Date.now();
    const hasSession = hasSessionHeaders();

    const eligible = candidates.filter((candidate) => {
      if (tier === 'hd' && !candidate.hd) return false;
      if (tier === 'fallback' && candidate.hd) return false;
      if (candidate.anonymous && !hasSession) return false;

      if (!ignoreCooldown) {
        const until = cooldowns.get(candidate.id);
        if (until && until > now) return false;
      }

      cooldowns.delete(candidate.id);
      return true;
    });

    if (!pinned) return eligible;

    const pinnedItem = eligible.find((candidate) => candidate.id === pinned);
    if (!pinnedItem) return eligible;

    return [pinnedItem, ...eligible.filter((candidate) => candidate.id !== pinned)];
  }

  function prewarmHd(): void {
    const hasSession = hasSessionHeaders();
    const hdCandidates = candidates.filter(
      (candidate) => candidate.hd && (!candidate.anonymous || hasSession),
    );

    const primary = hdCandidates[0];
    if (primary && !masters.has(primary.id)) {
      void loadMaster(primary).catch(() => {});
    }

    // Also prewarm a second independent HD session so an ad on the primary session recovers immediately in HD.
    const secondary =
      hdCandidates.find(
        (candidate) => candidate.id !== primary?.id && candidate.anonymous !== primary?.anonymous,
      ) ?? hdCandidates[1];

    if (secondary && !masters.has(secondary.id)) {
      void loadMaster(secondary).catch(() => {});
    }

    void loadArchiveMaster().catch(() => {});
  }

  return {
    setMasterUrl(url: string) {
      masterUrl = url;
    },

    registerPbpMaster(body: string, url: string) {
      if (!body.startsWith('#EXTM3U')) return;

      const parsed = parseMediaVariants(body, url);
      if (parsed.length) {
        masters.set('picture-by-picture@web', { variants: parsed, fetchedAt: Date.now() });
      }

      // Twitch triggers picture-by-picture right before a midroll: prewarm HD backups & archive.
      prewarmHd();
    },

    prewarm: prewarmHd,

    async fetchCleanBackup(
      target: Variant,
      signal?: AbortSignal | null,
      options: BackupFetchOptions = {},
    ) {
      const tier = options.tier ?? 'all';
      const list = orderedCandidates(tier, options.forceFresh);
      if (!list.length) return;

      // Try a previously proven pinned candidate alone first; otherwise probe the first wave in parallel.
      let startOffset = 0;
      if (pinned && list[0]?.id === pinned) {
        const first = await tryCandidate(list[0], target, signal, options);
        if (first || signal?.aborted) return first;
        startOffset = 1;
      }

      // Probe remaining candidates in parallel waves, selecting the highest-quality HD match.
      for (let offset = startOffset; offset < list.length; offset += PROBE_WAVE_SIZE) {
        if (signal?.aborted) return;

        const batch = list.slice(offset, offset + PROBE_WAVE_SIZE);
        const results = await Promise.all(
          batch.map((candidate) =>
            tryCandidate(candidate, target, signal, options).catch(() => undefined),
          ),
        );

        const winner = pickBestResult(results, target);
        if (winner) return winner;
      }
    },

    async fetchArchivePlaylist(target: Variant, signal?: AbortSignal | null) {
      const list = await loadArchiveMaster(signal);
      if (!list || signal?.aborted) return;

      const match = pickVariant(list, target);
      if (!match) return;

      const body = await fetchText(match.url, signal);
      if (!body?.startsWith('#EXTM3U')) {
        archiveCache = undefined;
        return;
      }

      return { url: match.url, body, variant: match };
    },
  };
}
