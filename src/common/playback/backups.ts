import {
  buildUsherUrl,
  buildVodUsherUrl,
  fetchAccessToken,
  fetchLiveArchiveId,
  fetchVodAccessToken,
  type GqlHeaders,
  type GqlTransport,
} from './gql.ts';
import { closestVariant, isCleanBackup, isMediaHost, variants, type Variant } from './hls.ts';

export interface BackupCandidate {
  id: string;
  playerType: string;
  platform: string;
  hd: boolean;
  anonymous?: boolean;
}

// Ordered by empirical clean-rate and video quality:
// HD Android/iOS with session auth first, then web HD, then PbP/autoplay, then signed-out.
export const BACKUP_CANDIDATES: readonly BackupCandidate[] = [
  { id: 'site@android', playerType: 'site', platform: 'android', hd: true },
  { id: 'site@ios', playerType: 'site', platform: 'ios', hd: true },
  { id: 'embed@web', playerType: 'embed', platform: 'web', hd: true },
  { id: 'popout@web', playerType: 'popout', platform: 'web', hd: true },
  { id: 'channel_home_live@web', playerType: 'channel_home_live', platform: 'web', hd: true },
  { id: 'picture-by-picture@web', playerType: 'picture-by-picture', platform: 'web', hd: false },
  { id: 'autoplay@android', playerType: 'autoplay', platform: 'android', hd: false },
  { id: 'embed@web:anon', playerType: 'embed', platform: 'web', anonymous: true, hd: true },
  { id: 'site@android:anon', playerType: 'site', platform: 'android', anonymous: true, hd: true },
];

const MASTER_TTL_MS = 10 * 60 * 1000;
const ARCHIVE_TTL_MS = 15 * 60 * 1000;
const ARCHIVE_MISS_TTL_MS = 2 * 60 * 1000;
const COOLDOWN_MS = 5000;
const PROBE_WAVE_SIZE = 4;

export interface BackupPool {
  setMasterUrl(url: string): void;
  registerPbpMaster(body: string, url: string): void;
  prewarm(): void;
  fetchCleanBackup(
    target: Variant,
    signal?: AbortSignal | null,
  ): Promise<{ candidateId: string; variant: Variant; body: string } | undefined>;
  fetchArchivePlaylist(
    target: Variant,
    signal?: AbortSignal | null,
  ): Promise<{ url: string; body: string } | undefined>;
}

export interface BackupPoolOptions {
  request: typeof fetch;
  channel: string;
  masterUrl?: string;
  getHeaders: () => GqlHeaders;
  gqlTransport?: GqlTransport;
  candidates?: readonly BackupCandidate[];
}

function parseMediaVariants(body: string, url: string): Variant[] {
  return variants(body, url).filter((item) => {
    const host = new URL(item.url);
    return host.hostname !== 'usher.ttvnw.net' && isMediaHost(host);
  });
}

function pickVariant(list: Variant[], target: Variant): Variant | undefined {
  return closestVariant(list, target) ?? (target.height ? list.find((v) => v.height > 0) : list[0]);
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
        signal: signal ?? undefined,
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
  ): Promise<{ candidateId: string; variant: Variant; body: string } | undefined> {
    const list = await loadMaster(candidate, signal);
    if (!list || signal?.aborted) return;

    const match = pickVariant(list, target);
    if (!match) return;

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

    if (candidate.hd) pinned = candidate.id;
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

  function orderedCandidates(): BackupCandidate[] {
    const now = Date.now();
    const loggedIn = Boolean(getHeaders().Authorization);

    const eligible = candidates.filter((candidate) => {
      if (candidate.anonymous && !loggedIn) return false;

      const until = cooldowns.get(candidate.id);
      if (until && until > now) return false;

      cooldowns.delete(candidate.id);
      return true;
    });

    if (!pinned) return eligible;

    const pinnedItem = eligible.find((candidate) => candidate.id === pinned);
    if (!pinnedItem) return eligible;

    return [pinnedItem, ...eligible.filter((candidate) => candidate.id !== pinned)];
  }

  function prewarmTop(): void {
    const first = candidates[0];
    if (first && !masters.has(first.id)) {
      void loadMaster(first).catch(() => {});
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

      // Twitch triggers picture-by-picture right before a midroll: prewarm top HD backup & archive.
      prewarmTop();
    },

    prewarm: prewarmTop,

    async fetchCleanBackup(target: Variant, signal?: AbortSignal | null) {
      const list = orderedCandidates();
      if (!list.length) return;

      // Try highest-priority (or pinned) candidate alone first for minimal overhead.
      const first = await tryCandidate(list[0]!, target, signal);
      if (first || signal?.aborted) return first;

      // Probe remaining candidates in parallel waves, preferring priority order.
      for (let offset = 1; offset < list.length; offset += PROBE_WAVE_SIZE) {
        if (signal?.aborted) return;

        const batch = list.slice(offset, offset + PROBE_WAVE_SIZE);
        const results = await Promise.all(
          batch.map((candidate) => tryCandidate(candidate, target, signal).catch(() => undefined)),
        );

        const winner = results.find((item) => item !== undefined);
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

      return { url: match.url, body };
    },
  };
}
