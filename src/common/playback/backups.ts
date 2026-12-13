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

export type BackupCandidate = {
  id: string;
  playerType: string;
  platform: string;
  hd: boolean;
  anonymous?: boolean;
};

// Ordered by empirical Dec 2026 clean-rate and video quality:
// HD Android/iOS with session auth first, then web HD, then always-clean PbP/autoplay, then anon.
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

export function createBackupPool({
  request,
  channel,
  masterUrl: initialMaster,
  getHeaders,
  gqlTransport,
  candidates = BACKUP_CANDIDATES,
}: BackupPoolOptions): BackupPool {
  let masterUrl = initialMaster;
  const masters = new Map<string, { variants: Variant[]; fetchedAt: number }>();
  const inflightMasters = new Map<string, Promise<Variant[] | undefined>>();
  const cooldowns = new Map<string, number>();
  let pinned: string | undefined;
  let archiveCache: { variants: Variant[]; fetchedAt: number } | { missUntil: number } | undefined;
  let inflightArchive: Promise<Variant[] | undefined> | undefined;

  async function fetchText(url: string, signal?: AbortSignal | null): Promise<string | undefined> {
    try {
      const res = await request(url, {
        credentials: 'omit',
        cache: 'no-store',
        signal: signal ?? undefined,
      });
      if (!res.ok) return;
      return await res.text();
    } catch {
      return;
    }
  }

  async function loadMaster(
    candidate: BackupCandidate,
    signal?: AbortSignal | null,
    forceFresh = false,
  ): Promise<Variant[] | undefined> {
    const now = Date.now();
    if (!forceFresh) {
      const cached = masters.get(candidate.id);
      if (cached && now - cached.fetchedAt < MASTER_TTL_MS && cached.variants.length) {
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
      const parsed = variants(body, url).filter((item) => {
        const host = new URL(item.url);
        return host.hostname !== 'usher.ttvnw.net' && isMediaHost(host);
      });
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
    const match =
      closestVariant(list, target) ?? (target.height ? list.find((v) => v.height > 0) : list[0]);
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
      const vodId = await fetchLiveArchiveId(request, channel, headers, {
        transport: gqlTransport,
        signal,
      });
      if (!vodId || signal?.aborted) {
        archiveCache = { missUntil: Date.now() + ARCHIVE_MISS_TTL_MS };
        return;
      }
      const access = await fetchVodAccessToken(request, vodId, headers, {
        transport: gqlTransport,
        signal,
      });
      if (!access || signal?.aborted) {
        archiveCache = { missUntil: Date.now() + ARCHIVE_MISS_TTL_MS };
        return;
      }
      const url = buildVodUsherUrl(vodId, access, masterUrl);
      const body = await fetchText(url, signal);
      if (!body?.startsWith('#EXTM3U')) {
        archiveCache = { missUntil: Date.now() + ARCHIVE_MISS_TTL_MS };
        return;
      }
      const parsed = variants(body, url);
      if (!parsed.length) {
        archiveCache = { missUntil: Date.now() + ARCHIVE_MISS_TTL_MS };
        return;
      }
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
    const eligible = candidates.filter((c) => {
      if (c.anonymous && !loggedIn) return false;
      const until = cooldowns.get(c.id);
      if (until && until > now) return false;
      cooldowns.delete(c.id);
      return true;
    });
    if (!pinned) return eligible;
    const pinnedItem = eligible.find((c) => c.id === pinned);
    if (!pinnedItem) return eligible;
    return [pinnedItem, ...eligible.filter((c) => c.id !== pinned)];
  }

  return {
    setMasterUrl(url: string) {
      masterUrl = url;
    },
    registerPbpMaster(body: string, url: string) {
      if (!body.startsWith('#EXTM3U')) return;
      const parsed = variants(body, url).filter((item) => {
        const host = new URL(item.url);
        return host.hostname !== 'usher.ttvnw.net' && isMediaHost(host);
      });
      if (parsed.length) {
        masters.set('picture-by-picture@web', { variants: parsed, fetchedAt: Date.now() });
      }
      // Twitch triggers picture-by-picture right before a midroll: prewarm top HD backup & archive.
      const first = candidates[0];
      if (first && !masters.has(first.id)) void loadMaster(first).catch(() => {});
      void loadArchiveMaster().catch(() => {});
    },
    prewarm() {
      const first = candidates[0];
      if (first && !masters.has(first.id)) void loadMaster(first).catch(() => {});
      void loadArchiveMaster().catch(() => {});
    },
    async fetchCleanBackup(target: Variant, signal?: AbortSignal | null) {
      const list = orderedCandidates();
      if (!list.length) return;
      // Try highest-priority (or pinned) candidate alone first for minimal overhead.
      const first = await tryCandidate(list[0]!, target, signal);
      if (first || signal?.aborted) return first;

      // Probe remaining candidates in parallel waves, preferring priority order.
      for (let offset = 1; offset < list.length; offset += 4) {
        if (signal?.aborted) return;
        const batch = list.slice(offset, offset + 4);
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
      const match =
        closestVariant(list, target) ?? (target.height ? list.find((v) => v.height > 0) : list[0]);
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
