import { mountOverlay } from '../../../shared/overlay.ts';
import type { Activity, BlockSource } from '../../../shared/types.ts';
import { kickChannelFromUrl } from '../channel.ts';

function mainKickPlayer(): HTMLElement | undefined {
  const fullscreen = document.fullscreenElement;
  const primary = document.getElementById('video-player');
  if (primary) {
    if (fullscreen instanceof HTMLElement && fullscreen.contains(primary)) return fullscreen;
    return primary.parentElement ?? primary;
  }

  let selected: HTMLElement | undefined;
  let area = 0;
  for (const video of document.querySelectorAll('video')) {
    const container =
      fullscreen instanceof HTMLElement && fullscreen.contains(video)
        ? fullscreen
        : video.parentElement;
    if (!container) continue;
    const rect = container.getBoundingClientRect();
    const size = rect.width * rect.height;
    if (size > area) {
      selected = container;
      area = size;
    }
  }
  return selected;
}

export interface KickShield {
  report(activity: Activity): void;
  setEnabled(value: boolean): void;
  clear(): void;
}

export function createKickShield(): KickShield {
  let enabled = false;
  let activity:
    | {
        id: string;
        start: number;
        expires: number;
        source: BlockSource | undefined;
        quality: string | undefined;
      }
    | undefined;
  let overlay: ReturnType<typeof mountOverlay> | undefined;
  let timer: number | undefined;

  function clear() {
    window.clearInterval(timer);
    timer = undefined;
    overlay?.remove();
    overlay = undefined;
    activity = undefined;
  }

  function sync() {
    if (!enabled) {
      overlay?.remove();
      overlay = undefined;
      return;
    }
    if (!activity || performance.now() > activity.expires) {
      clear();
      return;
    }
    const current = kickChannelFromUrl(location.href);
    if (current && current !== activity.id) {
      clear();
      return;
    }
    const player = mainKickPlayer();
    if (!player) {
      overlay?.remove();
      overlay = undefined;
      return;
    }
    if (!overlay?.attached(player)) {
      overlay?.remove();
      overlay = mountOverlay(player, 'data-kick-ad-overlay');
    }
    overlay.update(activity.start, activity.source, activity.quality);
  }

  window.addEventListener('pagehide', clear);
  window.addEventListener('popstate', sync);
  document.addEventListener('fullscreenchange', sync);
  window.navigation?.addEventListener('currententrychange', sync);

  return {
    setEnabled(value: boolean) {
      if (enabled === value) return;
      enabled = value;
      if (!enabled) {
        overlay?.remove();
        overlay = undefined;
      } else {
        sync();
      }
    },
    report(event: Activity) {
      if (event.state !== 'blocking') {
        if (activity?.id === event.id) clear();
        return;
      }
      const now = performance.now();
      activity = {
        id: event.id,
        start: activity?.id === event.id ? activity.start : now,
        expires: now + 6_000,
        source: event.source,
        quality: event.quality,
      };
      if (timer === undefined) timer = window.setInterval(sync, 250);
      sync();
    },
    clear,
  };
}
