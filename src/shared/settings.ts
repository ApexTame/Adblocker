import { api } from './api.ts';
import type { PlatformId } from './platforms.ts';

type PlatformFlags = Record<PlatformId, boolean>;

export type Settings = {
  platforms: PlatformFlags;
  stream: boolean;
  display: boolean;
  indicator: boolean;
  whitelist: string[];
};

const DEFAULT_PLATFORMS: PlatformFlags = {
  twitch: true,
  kick: false,
  peacock: false,
};

const defaults: Settings = {
  platforms: DEFAULT_PLATFORMS,
  stream: true,
  display: true,
  indicator: false,
  whitelist: [],
};

const TOTAL_BLOCKED_KEY = 'totalBlocked';

function parsePlatforms(value: unknown): PlatformFlags | undefined {
  if (value === undefined) return { ...DEFAULT_PLATFORMS };
  if (typeof value !== 'object' || value === null) return;
  const candidate = value as Record<string, unknown>;
  const twitch = candidate.twitch ?? DEFAULT_PLATFORMS.twitch;
  const kick = candidate.kick ?? DEFAULT_PLATFORMS.kick;
  const peacock = candidate.peacock ?? DEFAULT_PLATFORMS.peacock;
  if (typeof twitch !== 'boolean' || typeof kick !== 'boolean' || typeof peacock !== 'boolean') {
    return;
  }
  return { twitch, kick, peacock };
}

export function parseSettings(value: unknown): Settings | undefined {
  if (typeof value !== 'object' || value === null) return;
  const candidate = value as Record<string, unknown>;
  const { stream, display, indicator, whitelist } = candidate;
  const platforms = parsePlatforms(candidate.platforms);
  if (
    !platforms ||
    typeof stream !== 'boolean' ||
    typeof display !== 'boolean' ||
    typeof indicator !== 'boolean' ||
    !Array.isArray(whitelist) ||
    !whitelist.every((name) => typeof name === 'string' && /^\w{1,25}$/.test(name))
  ) {
    return;
  }
  return {
    platforms,
    stream,
    display,
    indicator,
    whitelist: [...new Set(whitelist.map((name) => name.toLowerCase()))],
  };
}

export async function readSettings(): Promise<Settings> {
  const values = await api.storage.local.get(defaults);
  return parseSettings(values) ?? { ...defaults, platforms: { ...DEFAULT_PLATFORMS } };
}

export async function readTotalBlocked(): Promise<number> {
  const values = await api.storage.local.get({ [TOTAL_BLOCKED_KEY]: 0 });
  const raw = values[TOTAL_BLOCKED_KEY];
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 0;
}

export async function writeTotalBlocked(count: number): Promise<void> {
  const safe = Math.max(0, Math.floor(count));
  await api.storage.local.set({ [TOTAL_BLOCKED_KEY]: safe });
}
