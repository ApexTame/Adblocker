import { channelFromUrl, isTrustedAvatarUrl, isTwitchUrl } from '../platforms/Twitch/channel.ts';
import { api } from '../shared/api.ts';
import {
  parseSettings,
  readSettings,
  readTotalBlocked,
  writeTotalBlocked,
  type Settings,
} from '../shared/settings.ts';
import type { ProtectionState, TabStatus } from '../shared/types.ts';
import { clearTabBadge, updateTabBadge } from './badge.ts';

async function applyTwitch(settings: Settings) {
  const existing = await api.scripting.getRegisteredContentScripts();
  const twitchEnabled = settings.platforms.twitch;
  const streamEnabled = twitchEnabled && settings.stream;
  const displayEnabled = twitchEnabled && settings.display;

  for (const id of ['bridge', 'stream', 'display', 'indicator'] as const) {
    const enabled =
      id === 'display'
        ? displayEnabled
        : streamEnabled && (id !== 'indicator' || settings.indicator);
    if (existing.some((script) => script.id === id) === enabled) continue;
    if (!enabled) {
      await api.scripting.unregisterContentScripts({ ids: [id] });
      continue;
    }
    await api.scripting.registerContentScripts([
      {
        id,
        matches: ['https://*.twitch.tv/*'],
        allFrames: true,
        runAt: 'document_start',
        ...(id === 'bridge' ? { js: ['bridge.js'] } : { css: [id + '.css'] }),
        ...(id === 'stream' ? { js: ['page.js'], world: 'MAIN' as const } : {}),
      },
    ]);
  }

  await api.declarativeNetRequest.updateEnabledRulesets(
    displayEnabled ? { enableRulesetIds: ['display'] } : { disableRulesetIds: ['display'] },
  );
}

let pending = Promise.resolve();
function refresh(settings?: Settings) {
  pending = pending
    .catch(() => {})
    .then(async () => {
      const previous = await readSettings();
      try {
        const next = settings ?? previous;
        await applyTwitch(next);
        if (settings) {
          await api.storage.local.set(settings);
        }
        await syncBadgesForSettings(next);
      } catch (error) {
        if (settings) await applyTwitch(previous);
        throw error;
      }
    });
  return pending;
}

let totalQueue = Promise.resolve();
function addTotalBlocked(delta: number) {
  if (!Number.isInteger(delta) || delta <= 0) return;
  const clamped = Math.min(delta, 50);
  totalQueue = totalQueue
    .catch(() => {})
    .then(async () => {
      const current = await readTotalBlocked();
      await writeTotalBlocked(current + clamped);
    });
}

async function syncBadgesForSettings(settings: Settings) {
  try {
    const tabs = await api.tabs.query({ url: 'https://*.twitch.tv/*' });
    const twitchActive = settings.platforms.twitch && (settings.stream || settings.display);
    for (const tab of tabs) {
      if (tab.id === undefined) continue;
      const channel = channelFromUrl(tab.url ?? '');
      if (!twitchActive || (channel && settings.whitelist.includes(channel))) {
        await clearTabBadge(tab.id);
      }
    }
  } catch {
    // Ignore if tabs query fails during startup.
  }
}

async function tabStatus(tabId: number): Promise<TabStatus> {
  const [settings, tab, totalBlocked] = await Promise.all([
    readSettings(),
    api.tabs.get(tabId),
    readTotalBlocked(),
  ]);
  const channel = channelFromUrl(tab.url ?? '');
  const info = await api.tabs
    .sendMessage(tabId, { type: 'counters' }, { frameId: 0 })
    .catch(() => undefined);
  const current = info?.channel === channel ? info : undefined;
  let state: ProtectionState = 'ready';
  if (!settings.platforms.twitch || !settings.stream) state = 'off';
  else if (channel && settings.whitelist.includes(channel)) state = 'whitelisted';
  else if (current?.state === 'blocking') state = 'blocking';
  const blocked = typeof current?.blocked === 'number' ? current.blocked : 0;
  const avatar =
    typeof current?.avatar === 'string' && isTrustedAvatarUrl(current.avatar)
      ? current.avatar
      : undefined;
  const displayName =
    typeof current?.displayName === 'string' && current.displayName.length <= 25
      ? current.displayName
      : undefined;
  await updateTabBadge(tabId, blocked, state);
  return {
    state,
    source: typeof current?.source === 'string' ? current.source : undefined,
    adPlaying: current?.adPlaying === true,
    blocked,
    backups: typeof current?.backups === 'number' ? current.backups : 0,
    totalBlocked,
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
  if (changeInfo.url && !isTwitchUrl(changeInfo.url)) {
    void clearTabBadge(tabId);
  }
});

api.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== api.runtime.id || !message || typeof message !== 'object') return;

  // Content script badge & counter updates from Twitch top frame.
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
    addTotalBlocked(delta);
    void readSettings().then((settings) => {
      const channel = channelFromUrl(url);
      let effectiveState: ProtectionState = rawState;
      if (!settings.platforms.twitch || (!settings.stream && !settings.display)) {
        effectiveState = 'off';
      } else if (channel && settings.whitelist.includes(channel)) {
        effectiveState = 'whitelisted';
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
    readTotalBlocked().then(reply, () => reply(0));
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
