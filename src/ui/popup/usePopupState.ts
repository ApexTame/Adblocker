import { useEffect, useState } from 'react';
import { channelFromUrl, isTwitchUrl } from '../../platforms/Twitch/channel.ts';
import { api } from '../../shared/api.ts';
import type { PlatformId } from '../../shared/platforms.ts';
import { readSettings, readTotalBlocked, type Settings } from '../../shared/settings.ts';
import type { TabStatus } from '../../shared/types.ts';

export interface TwitchTab {
  id: number;
  channel: string | undefined;
  status?: TabStatus | undefined;
}

function useTwitchTab(settings?: Settings) {
  const [tab, setTab] = useState<TwitchTab>();
  const [totalBlocked, setTotalBlocked] = useState(0);

  useEffect(() => {
    if (!settings) return;
    let closed = false;
    let timer: number;

    async function refresh() {
      let current: TwitchTab | undefined;
      let total: number;
      try {
        const [active] = await api.tabs.query({ active: true, currentWindow: true });
        if (active?.id !== undefined && active.url && isTwitchUrl(active.url)) {
          const status: TabStatus | undefined = await api.runtime.sendMessage({
            type: 'status',
            tabId: active.id,
          });
          current = { id: active.id, channel: channelFromUrl(active.url), status };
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
  const [changed, setChanged] = useState(false);
  const { tab, totalBlocked } = useTwitchTab(settings);

  useEffect(() => {
    readSettings().then(setSettings, () => setError('Could not load settings.'));
  }, []);

  async function update(patch: Partial<Settings>) {
    if (!settings || busy) return false;
    const next: Settings = {
      ...settings,
      ...patch,
      platforms: patch.platforms
        ? { ...settings.platforms, ...patch.platforms }
        : settings.platforms,
    };
    const twitchToggled =
      patch.platforms !== undefined && patch.platforms.twitch !== settings.platforms.twitch;
    const needsReload =
      twitchToggled ||
      patch.stream !== undefined ||
      patch.display !== undefined ||
      patch.whitelist !== undefined;
    setBusy(true);
    setError('');
    try {
      if ((await api.runtime.sendMessage(next)) !== true) throw new Error('Save failed');
      setSettings(next);
      if (needsReload) setChanged(true);
      return true;
    } catch {
      setError('Could not save settings. Try again.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  function togglePlatform(id: PlatformId, enabled: boolean) {
    if (!settings) return Promise.resolve(false);
    return update({ platforms: { ...settings.platforms, [id]: enabled } });
  }

  async function reload() {
    if (!tab) return;
    try {
      await api.tabs.reload(tab.id);
      window.close();
    } catch {
      setError('Reload Twitch to apply changes.');
    }
  }

  return { settings, tab, totalBlocked, busy, error, changed, update, togglePlatform, reload };
}
