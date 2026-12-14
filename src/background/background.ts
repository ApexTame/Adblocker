import {
  isKickUrl,
  isTrustedKickAvatarUrl,
  kickChannelFromUrl,
} from '../platforms/Kick/channel.ts';
import {
  isPeacockUrl,
  isTrustedPeacockAvatarUrl,
  peacockAssetFromUrl,
} from '../platforms/Peacock/channel.ts';
import {
  channelFromUrl as twitchChannelFromUrl,
  isTrustedAvatarUrl as isTrustedTwitchAvatarUrl,
  isTwitchUrl,
} from '../platforms/Twitch/channel.ts';
import { api } from '../shared/api.ts';
import type { PlatformId } from '../shared/platforms.ts';
import {
  parseSettings,
  readPlatformTotals,
  readSettings,
  writePlatformTotal,
  type Settings,
} from '../shared/settings.ts';
import type { ProtectionState, TabStatus } from '../shared/types.ts';
import { clearTabBadge, updateTabBadge } from './badge.ts';

function platformFromUrl(url: string): PlatformId | undefined {
  if (isTwitchUrl(url)) return 'twitch';
  if (isKickUrl(url)) return 'kick';
  if (isPeacockUrl(url)) return 'peacock';
  return undefined;
}

function channelForTab(platform: PlatformId, url: string): string | undefined {
  if (platform === 'kick') return kickChannelFromUrl(url);
  if (platform === 'peacock') return peacockAssetFromUrl(url);
  return twitchChannelFromUrl(url);
}

function isPlatformActive(
  platform: PlatformId,
  settings: Settings,
  includeDisplay = true,
): boolean {
  if (!settings.platforms[platform]) return false;
  if (platform === 'kick') {
    const { live, vod, endStream, banners } = settings.kick;
    return live || vod || endStream || banners;
  }
  if (platform === 'peacock') {
    return settings.peacock.vod || settings.peacock.live;
  }
  return includeDisplay ? settings.stream || settings.display : settings.stream;
}

function isWhitelisted(
  platform: PlatformId,
  settings: Settings,
  channel: string | undefined,
): boolean {
  if (!channel) return false;
  if (platform === 'kick') return settings.kick.whitelist.includes(channel);
  if (platform === 'twitch') return settings.whitelist.includes(channel);
  return false;
}

function resolveProtectionState(
  platform: PlatformId,
  settings: Settings,
  channel: string | undefined,
  blocking: boolean,
  includeDisplay: boolean,
  subscribed = false,
): ProtectionState {
  if (!isPlatformActive(platform, settings, includeDisplay)) return 'off';
  if (subscribed && platform === 'twitch') return 'subscribed';
  if (isWhitelisted(platform, settings, channel)) return 'whitelisted';
  return blocking ? 'blocking' : 'ready';
}

function isTrustedPlatformAvatar(platform: PlatformId, url: string): boolean {
  if (platform === 'kick') return isTrustedKickAvatarUrl(url);
  if (platform === 'peacock') return isTrustedPeacockAvatarUrl(url);
  return isTrustedTwitchAvatarUrl(url);
}

function sanitizeCount(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 0;
}

async function syncScript(
  existing: chrome.scripting.RegisteredContentScript[],
  id: string,
  enabled: boolean,
  definition: chrome.scripting.RegisteredContentScript,
) {
  if (existing.some((script) => script.id === id) === enabled) return;
  if (!enabled) {
    await api.scripting.unregisterContentScripts({ ids: [id] });
    return;
  }
  await api.scripting.registerContentScripts([definition]);
}

async function apply(settings: Settings) {
  const existing = await api.scripting.getRegisteredContentScripts();

  const twitchStream = settings.platforms.twitch && settings.stream;
  const twitchDisplay = settings.platforms.twitch && settings.display;

  for (const id of ['bridge', 'stream', 'display', 'indicator'] as const) {
    const enabled =
      id === 'display' ? twitchDisplay : twitchStream && (id !== 'indicator' || settings.indicator);
    await syncScript(existing, id, enabled, {
      id,
      matches: ['https://*.twitch.tv/*'],
      allFrames: true,
      runAt: 'document_start',
      ...(id === 'bridge' ? { js: ['bridge.js'] } : { css: [id + '.css'] }),
      ...(id === 'stream' ? { js: ['page.js'], world: 'MAIN' as const } : {}),
    });
  }

  await api.declarativeNetRequest.updateEnabledRulesets(
    twitchDisplay ? { enableRulesetIds: ['display'] } : { disableRulesetIds: ['display'] },
  );

  const kickActive = isPlatformActive('kick', settings);
  await syncScript(existing, 'kick-bridge', kickActive, {
    id: 'kick-bridge',
    matches: ['https://*.kick.com/*'],
    allFrames: true,
    runAt: 'document_start',
    js: ['kick-bridge.js'],
  });
  await syncScript(existing, 'kick-page', kickActive, {
    id: 'kick-page',
    matches: ['https://*.kick.com/*'],
    allFrames: true,
    runAt: 'document_start',
    js: ['kick-page.js'],
    world: 'MAIN',
  });

  const peacockActive = isPlatformActive('peacock', settings);
  await syncScript(existing, 'peacock-bridge', peacockActive, {
    id: 'peacock-bridge',
    matches: ['https://*.peacocktv.com/*'],
    allFrames: true,
    runAt: 'document_start',
    js: ['peacock-bridge.js'],
  });
  await syncScript(existing, 'peacock-page', peacockActive, {
    id: 'peacock-page',
    matches: ['https://*.peacocktv.com/*'],
    allFrames: true,
    runAt: 'document_start',
    js: ['peacock-page.js'],
    world: 'MAIN',
  });
}

let pending = Promise.resolve();
function refresh(settings?: Settings) {
  pending = pending
    .catch(() => {})
    .then(async () => {
      const previous = await readSettings();
      try {
        const next = settings ?? previous;
        await apply(next);
        if (settings) {
          await api.storage.local.set(settings);
        }
        await syncBadgesForSettings(next);
      } catch (error) {
        if (settings) await apply(previous);
        throw error;
      }
    });
  return pending;
}

let totalQueue = Promise.resolve();
function addTotalBlocked(platform: PlatformId, delta: number) {
  if (!Number.isInteger(delta) || delta <= 0) return;
  const clamped = Math.min(delta, 50);
  totalQueue = totalQueue
    .catch(() => {})
    .then(async () => {
      const totals = await readPlatformTotals();
      await writePlatformTotal(platform, totals[platform] + clamped);
    });
}

const PLATFORM_URL_PATTERNS: readonly [PlatformId, string][] = [
  ['twitch', 'https://*.twitch.tv/*'],
  ['kick', 'https://*.kick.com/*'],
  ['peacock', 'https://*.peacocktv.com/*'],
];

async function syncBadgesForSettings(settings: Settings) {
  try {
    const groups = await Promise.all(
      PLATFORM_URL_PATTERNS.map(
        async ([platform, url]) => [platform, await api.tabs.query({ url })] as const,
      ),
    );

    for (const [platform, tabs] of groups) {
      const active = isPlatformActive(platform, settings);
      for (const tab of tabs) {
        if (tab.id === undefined) continue;
        const channel = channelForTab(platform, tab.url ?? '');
        if (!active || isWhitelisted(platform, settings, channel)) {
          await clearTabBadge(tab.id);
        }
      }
    }
  } catch {
    // Ignore if tabs query fails during startup.
  }
}

async function tabStatus(tabId: number): Promise<TabStatus> {
  const [settings, tab, totals] = await Promise.all([
    readSettings(),
    api.tabs.get(tabId),
    readPlatformTotals(),
  ]);
  const url = tab.url ?? '';
  const platform = platformFromUrl(url) ?? 'twitch';
  const channel = channelForTab(platform, url);
  const info = await api.tabs
    .sendMessage(tabId, { type: 'counters' }, { frameId: 0 })
    .catch(() => undefined);
  const current = info?.channel === channel ? info : undefined;

  const state = resolveProtectionState(
    platform,
    settings,
    channel,
    current?.state === 'blocking',
    false,
    current?.subscribed === true,
  );
  const blocked = typeof current?.blocked === 'number' ? current.blocked : 0;
  const avatar =
    typeof current?.avatar === 'string' && isTrustedPlatformAvatar(platform, current.avatar)
      ? current.avatar
      : undefined;
  const maxNameLen = platform === 'twitch' ? 50 : 100;
  const displayName =
    typeof current?.displayName === 'string' && current.displayName.length <= maxNameLen
      ? current.displayName
      : undefined;

  await updateTabBadge(tabId, blocked, state);
  return {
    state,
    source: typeof current?.source === 'string' ? current.source : undefined,
    adPlaying: current?.adPlaying === true,
    blocked,
    backups: typeof current?.backups === 'number' ? current.backups : 0,
    totalBlocked: totals[platform],
    avatar,
    displayName,
  };
}

api.runtime.onInstalled.addListener(() => {
  void refresh();
});

api.runtime.onStartup.addListener(() => {
  void refresh();
});

api.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading') {
    void clearTabBadge(tabId);
    return;
  }
  if (changeInfo.url && !platformFromUrl(changeInfo.url)) {
    void clearTabBadge(tabId);
  }
});

api.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== api.runtime.id || !message || typeof message !== 'object') return;

  // Content script badge & counter updates from Twitch, Kick, or Peacock top frame.
  if (message.type === 'badge' && sender.tab?.id !== undefined && sender.frameId === 0) {
    const blocked = sanitizeCount(message.blocked);
    const delta = sanitizeCount(message.delta);
    const blocking = message.state === 'blocking';
    const subscribed = message.subscribed === true || message.state === 'subscribed';
    const tabId = sender.tab.id;
    const url = sender.tab.url ?? sender.url ?? '';
    const platform = platformFromUrl(url) ?? 'twitch';
    if (!subscribed) addTotalBlocked(platform, delta);
    void readSettings().then((settings) => {
      const channel = channelForTab(platform, url);
      const effectiveState = resolveProtectionState(
        platform,
        settings,
        channel,
        blocking,
        true,
        subscribed,
      );
      return updateTabBadge(tabId, blocked, effectiveState);
    });
    return;
  }

  if (sender.url !== api.runtime.getURL('index.html')) return;

  if (message.type === 'status' && Number.isInteger(message.tabId)) {
    tabStatus(message.tabId).then(reply, () => reply(null));
    return true;
  }

  const settings = parseSettings(message);
  if (!settings) {
    reply(false);
    return;
  }
  refresh(settings).then(
    () => reply(true),
    () => reply(false),
  );
  return true;
});
