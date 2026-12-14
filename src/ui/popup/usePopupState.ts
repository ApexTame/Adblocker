import { useEffect, useState } from 'react';
import { isKickUrl, kickChannelFromUrl } from '../../platforms/Kick/channel.ts';
import { isPeacockUrl, peacockAssetFromUrl } from '../../platforms/Peacock/channel.ts';
import { channelFromUrl, isTwitchUrl } from '../../platforms/Twitch/channel.ts';
import { api } from '../../shared/api.ts';
import type { PlatformId } from '../../shared/platforms.ts';
import {
  readSettings,
  readTotalBlocked,
  type KickSettings,
  type PeacockSettings,
  type Settings,
} from '../../shared/settings.ts';
import type { TabStatus } from '../../shared/types.ts';

export interface ActiveTab {
  id: number;
  platform: PlatformId;
  channel: string | undefined;
  status?: TabStatus | undefined;
}

function useActiveTab(settings?: Settings) {
  const [tab, setTab] = useState<ActiveTab>();
  const [totalBlocked, setTotalBlocked] = useState(0);

  useEffect(() => {
    if (!settings) return;
    let closed = false;
    let timer: number;

    async function refresh() {
      let current: ActiveTab | undefined;
      let total: number;
      try {
        const [active] = await api.tabs.query({ active: true, currentWindow: true });
        const url = active?.url ?? '';
        const platform: PlatformId | undefined = isTwitchUrl(url)
          ? 'twitch'
          : isKickUrl(url)
            ? 'kick'
            : isPeacockUrl(url)
              ? 'peacock'
              : undefined;
        if (active?.id !== undefined && platform) {
          const status: TabStatus | undefined = await api.runtime.sendMessage({
            type: 'status',
            tabId: active.id,
          });
          current = {
            id: active.id,
            platform,
            channel:
              platform === 'twitch'
                ? channelFromUrl(url)
                : platform === 'kick'
                  ? kickChannelFromUrl(url)
                  : peacockAssetFromUrl(url),
            status,
          };
          total = status?.totalBlocked ?? (await readTotalBlocked());
        } else {
          total = await readTotalBlocked();
        }
      } catch {
        total = await readTotalBlocked().catch(() => 0);
      }
      if (closed) return;
      setTab(current);
      setTotalBlocked(total);
      timer = window.setTimeout(refresh, 2000);
    }

    void refresh();
    return () => {
      closed = true;
      window.clearTimeout(timer);
    };
  }, [settings]);

  return { tab, totalBlocked };
}

export function usePopupState() {
  const [settings, setSettings] = useState<Settings>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [changedPlatform, setChangedPlatform] = useState<PlatformId>();
  const { tab, totalBlocked } = useActiveTab(settings);

  useEffect(() => {
    readSettings().then(setSettings, () => setError('Could not load settings.'));
  }, []);

  async function save(next: Settings, reloadTarget?: PlatformId) {
    if (busy) return false;
    setBusy(true);
    setError('');
    try {
      if ((await api.runtime.sendMessage(next)) !== true) throw new Error('Save failed');
      setSettings(next);
      if (reloadTarget) setChangedPlatform(reloadTarget);
      return true;
    } catch {
      setError('Could not save settings. Try again.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  function update(patch: Partial<Settings>) {
    if (!settings) return Promise.resolve(false);
    const next: Settings = {
      ...settings,
      ...patch,
      platforms: patch.platforms
        ? { ...settings.platforms, ...patch.platforms }
        : settings.platforms,
      kick: patch.kick ? { ...settings.kick, ...patch.kick } : settings.kick,
      peacock: patch.peacock ? { ...settings.peacock, ...patch.peacock } : settings.peacock,
    };
    const needsTwitchReload =
      patch.stream !== undefined || patch.display !== undefined || patch.whitelist !== undefined;
    return save(next, needsTwitchReload ? 'twitch' : undefined);
  }

  function updateKick(patch: Partial<KickSettings>) {
    if (!settings) return Promise.resolve(false);
    const next: Settings = {
      ...settings,
      kick: { ...settings.kick, ...patch },
    };
    const needsKickReload =
      patch.live !== undefined ||
      patch.vod !== undefined ||
      patch.endStream !== undefined ||
      patch.banners !== undefined ||
      patch.whitelist !== undefined;
    return save(next, needsKickReload ? 'kick' : undefined);
  }

  function updatePeacock(patch: Partial<PeacockSettings>) {
    if (!settings) return Promise.resolve(false);
    const next: Settings = {
      ...settings,
      peacock: { ...settings.peacock, ...patch },
    };
    const needsPeacockReload = patch.vod !== undefined || patch.live !== undefined;
    return save(next, needsPeacockReload ? 'peacock' : undefined);
  }

  function togglePlatform(id: PlatformId, enabled: boolean) {
    if (!settings) return Promise.resolve(false);
    const next: Settings = {
      ...settings,
      platforms: { ...settings.platforms, [id]: enabled },
    };
    return save(next, id);
  }

  async function reload() {
    if (!tab) return;
    try {
      await api.tabs.reload(tab.id);
      window.close();
    } catch {
      setError('Reload the tab to apply changes.');
    }
  }

  return {
    settings,
    tab,
    totalBlocked,
    busy,
    error,
    changedPlatform,
    update,
    updateKick,
    updatePeacock,
    togglePlatform,
    reload,
  };
}
