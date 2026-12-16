import { api } from './api.ts';
import { readSettings, type Settings } from './settings.ts';

export interface BadgeReport {
  blocked: number;
  delta: number;
  state: 'ready' | 'blocking' | 'subscribed';
  subscribed?: boolean;
}

export function reportTabBadge(report: BadgeReport): void {
  try {
    void api.runtime.sendMessage({ type: 'badge', ...report }).catch(() => {});
  } catch {
    // Ignore when extension context reloads.
  }
}

export function watchNavigation(onNavigate: () => void): void {
  window.addEventListener('pageshow', onNavigate);
  window.addEventListener('popstate', onNavigate);
  window.navigation?.addEventListener('currententrychange', onNavigate);
}

export function createIdleTimer(
  delayMs: number,
  onIdle: () => void,
): {
  arm: () => void;
  cancel: () => void;
} {
  let timer: number | undefined;
  return {
    arm() {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        onIdle();
      }, delayMs);
    },
    cancel() {
      window.clearTimeout(timer);
      timer = undefined;
    },
  };
}

export function createSettingsWatcher(onSettings: (settings: Settings) => void): {
  refresh: () => Promise<void>;
  pushCached: () => void;
} {
  let latest: Settings | undefined;

  async function refresh(): Promise<void> {
    latest = await readSettings();
    onSettings(latest);
  }

  void refresh();
  api.storage.onChanged.addListener((_, area) => {
    if (area === 'local') void refresh();
  });

  return {
    refresh,
    pushCached() {
      if (latest) onSettings(latest);
      else void refresh();
    },
  };
}
