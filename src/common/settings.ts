declare const browser: typeof chrome;
export const api = typeof browser === 'undefined' ? chrome : browser;

export const defaults = {
  stream: true,
  display: true,
  indicator: false,
  whitelist: [] as string[],
};
export type Settings = typeof defaults;

const TOTAL_BLOCKED_KEY = 'totalBlocked';

const reserved = new Set([
  'directory',
  'downloads',
  'friends',
  'inventory',
  'jobs',
  'messages',
  'moderator',
  'p',
  'popout',
  'prime',
  'privacy',
  'search',
  'settings',
  'store',
  'subscriptions',
  'turbo',
  'videos',
  'wallet',
]);

export function isTwitchUrl(value: string): boolean {
  return /^https:\/\/(?:[\w-]+\.)*twitch\.tv\//.test(value);
}

export function channelFromUrl(value: string) {
  if (!URL.canParse(value)) return;
  const url = new URL(value);
  if (url.protocol !== 'https:' || !/^(?:(?:www|m|player)\.)?twitch\.tv$/.test(url.host)) return;
  const [, first, second] = url.pathname.toLowerCase().split('/');
  const name =
    url.hostname === 'player.twitch.tv'
      ? url.searchParams.get('channel')?.toLowerCase()
      : first === 'popout' || first === 'moderator'
        ? second
        : first;
  if (name && /^\w{1,25}$/.test(name) && !reserved.has(name)) return name;
}

export function parseSettings(value: Partial<Settings>): Settings | undefined {
  const { stream, display, indicator, whitelist } = value;
  if (
    typeof stream !== 'boolean' ||
    typeof display !== 'boolean' ||
    typeof indicator !== 'boolean' ||
    !Array.isArray(whitelist) ||
    !whitelist.every((name) => typeof name === 'string' && /^\w{1,25}$/.test(name))
  ) {
    return;
  }
  return {
    stream,
    display,
    indicator,
    whitelist: [...new Set(whitelist.map((name) => name.toLowerCase()))],
  };
}

export async function readSettings(): Promise<Settings> {
  const values = await api.storage.local.get(defaults);
  return parseSettings(values) ?? defaults;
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
