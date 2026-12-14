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

  const twitchEnabled = settings.platforms.twitch;
  const twitchStream = twitchEnabled && settings.stream;
  const twitchDisplay = twitchEnabled && settings.display;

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

  const kickActive =
    settings.platforms.kick &&
    (settings.kick.live || settings.kick.vod || settings.kick.endStream || settings.kick.banners);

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

  const peacockActive =
    settings.platforms.peacock && (settings.peacock.vod || settings.peacock.live);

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

async function syncBadgesForSettings(settings: Settings) {
  try {
    const [twitchTabs, kickTabs, peacockTabs] = await Promise.all([
      api.tabs.query({ url: 'https://*.twitch.tv/*' }),
      api.tabs.query({ url: 'https://*.kick.com/*' }),
      api.tabs.query({ url: 'https://*.peacocktv.com/*' }),
    ]);

    const twitchActive = settings.platforms.twitch && (settings.stream || settings.display);
    for (const tab of twitchTabs) {
      if (tab.id === undefined) continue;
      const channel = twitchChannelFromUrl(tab.url ?? '');
      if (!twitchActive || (channel && settings.whitelist.includes(channel))) {
        await clearTabBadge(tab.id);
      }
    }

    const kickActive =
      settings.platforms.kick &&
      (settings.kick.live || settings.kick.vod || settings.kick.endStream || settings.kick.banners);
    for (const tab of kickTabs) {
      if (tab.id === undefined) continue;
      const channel = kickChannelFromUrl(tab.url ?? '');
      if (!kickActive || (channel && settings.kick.whitelist.includes(channel))) {
        await clearTabBadge(tab.id);
      }
    }

    const peacockActive =
      settings.platforms.peacock && (settings.peacock.vod || settings.peacock.live);
    for (const tab of peacockTabs) {
      if (tab.id === undefined) continue;
      if (!peacockActive) {
        await clearTabBadge(tab.id);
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
  const kick = isKickUrl(url);
  const peacock = isPeacockUrl(url);
  const platform: PlatformId = kick ? 'kick' : peacock ? 'peacock' : 'twitch';
  const channel = kick
    ? kickChannelFromUrl(url)
    : peacock
      ? peacockAssetFromUrl(url)
      : twitchChannelFromUrl(url);
  const info = await api.tabs
    .sendMessage(tabId, { type: 'counters' }, { frameId: 0 })
    .catch(() => undefined);
  const current = info?.channel === channel ? info : undefined;

  let state: ProtectionState = 'ready';
  if (kick) {
    const kickActive =
      settings.platforms.kick &&
      (settings.kick.live || settings.kick.vod || settings.kick.endStream || settings.kick.banners);
    if (!kickActive) state = 'off';
    else if (channel && settings.kick.whitelist.includes(channel)) state = 'whitelisted';
    else if (current?.state === 'blocking') state = 'blocking';
  } else if (peacock) {
    const peacockActive =
      settings.platforms.peacock && (settings.peacock.vod || settings.peacock.live);
    if (!peacockActive) state = 'off';
    else if (current?.state === 'blocking') state = 'blocking';
  } else {
    if (!settings.platforms.twitch || !settings.stream) state = 'off';
    else if (channel && settings.whitelist.includes(channel)) state = 'whitelisted';
    else if (current?.state === 'blocking') state = 'blocking';
  }

  const blocked = typeof current?.blocked === 'number' ? current.blocked : 0;
  const avatarValid = kick
    ? isTrustedKickAvatarUrl
    : peacock
      ? isTrustedPeacockAvatarUrl
      : isTrustedTwitchAvatarUrl;
  const avatar =
    typeof current?.avatar === 'string' && avatarValid(current.avatar) ? current.avatar : undefined;
  const maxNameLen = kick || peacock ? 100 : 25;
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
  if (
    changeInfo.url &&
    !isTwitchUrl(changeInfo.url) &&
    !isKickUrl(changeInfo.url) &&
    !isPeacockUrl(changeInfo.url)
  ) {
    void clearTabBadge(tabId);
  }
});

api.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== api.runtime.id || !message || typeof message !== 'object') return;

  // Content script badge & counter updates from Twitch, Kick, or Peacock top frame.
  if (message.type === 'badge' && sender.tab?.id !== undefined && sender.frameId === 0) {
    const blocked =
      typeof message.blocked === 'number' && Number.isFinite(message.blocked)
        ? Math.max(0, Math.floor(message.blocked))
        : 0;
    const delta =
      typeof message.delta === 'number' && Number.isFinite(message.delta)
        ? Math.max(0, Math.floor(message.delta))
        : 0;
    const rawState = message.state === 'blocking' ? 'blocking' : 'ready';
    const tabId = sender.tab.id;
    const url = sender.tab.url ?? sender.url ?? '';
    const platform: PlatformId = isKickUrl(url) ? 'kick' : isPeacockUrl(url) ? 'peacock' : 'twitch';
    addTotalBlocked(platform, delta);
    void readSettings().then((settings) => {
      let effectiveState: ProtectionState = rawState;
      if (isKickUrl(url)) {
        const channel = kickChannelFromUrl(url);
        const kickActive =
          settings.platforms.kick &&
          (settings.kick.live ||
            settings.kick.vod ||
            settings.kick.endStream ||
            settings.kick.banners);
        if (!kickActive) effectiveState = 'off';
        else if (channel && settings.kick.whitelist.includes(channel)) {
          effectiveState = 'whitelisted';
        }
      } else if (isPeacockUrl(url)) {
        const peacockActive =
          settings.platforms.peacock && (settings.peacock.vod || settings.peacock.live);
        if (!peacockActive) effectiveState = 'off';
      } else {
        const channel = twitchChannelFromUrl(url);
        if (!settings.platforms.twitch || (!settings.stream && !settings.display)) {
          effectiveState = 'off';
        } else if (channel && settings.whitelist.includes(channel)) {
          effectiveState = 'whitelisted';
        }
      }
      return updateTabBadge(tabId, blocked, effectiveState);
    });
    return;
  }

  if (sender.url !== api.runtime.getURL('index.html')) return;

  if (message.type === 'status' && Number.isInteger(message.tabId)) {
    tabStatus(message.tabId).then(reply, () => reply(null));
    return true;
  }

  if (message.type === 'total') {
    readPlatformTotals().then(reply, () => reply({ twitch: 0, kick: 0, peacock: 0 }));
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
