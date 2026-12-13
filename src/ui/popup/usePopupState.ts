import { useEffect, useState } from 'react';
import type { TabStatus } from '../../common/activity.ts';
import {
  api,
  channelFromUrl,
  isTwitchUrl,
  readSettings,
  readTotalBlocked,
  type Settings,
} from '../../common/settings.ts';

interface TwitchTab {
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
    const next = { ...settings, ...patch };
    const needsReload =
      patch.stream !== undefined || patch.display !== undefined || patch.whitelist !== undefined;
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

  async function reload() {
    if (!tab) return;
    try {
      await api.tabs.reload(tab.id);
      window.close();
    } catch {
      setError('Reload Twitch to apply changes.');
    }
  }

  return { settings, tab, totalBlocked, busy, error, changed, update, reload };
}
