import { mountOverlay } from '../../../shared/overlay.ts';
import type { Activity, BlockSource } from '../../../shared/types.ts';
import { channelFromUrl } from '../channel.ts';

const PLAYER_SELECTOR =
  '.video-player__container, [data-a-target="video-player"], .video-player, .persistent-player';

function mainPlayer(): HTMLElement | undefined {
  let selected: HTMLElement | undefined;
  let area = 0;

  const fullscreen = document.fullscreenElement;

  for (const video of document.querySelectorAll('video')) {
    const container =
      fullscreen instanceof HTMLElement && fullscreen.contains(video)
        ? fullscreen
        : video.closest<HTMLElement>(PLAYER_SELECTOR);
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

export interface AdBreakShield {
  report(activity: Activity): void;
  setEnabled(value: boolean): void;
}

export function shieldAdBreaks(): AdBreakShield {
  let enabled: boolean | undefined;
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

  function isEnabled(): boolean {
    if (enabled !== undefined) return enabled;
    return Boolean(
      document.documentElement &&
      getComputedStyle(document.documentElement).getPropertyValue('--ta-show-badge').trim() === '1',
    );
  }

  function hideOverlay() {
    window.clearTimeout(timer);
    overlay?.remove();
    overlay = undefined;
  }

  function clear() {
    hideOverlay();
    activity = undefined;
  }

  function matchesChannel(id: string): boolean {
    const current = channelFromUrl(location.href);
    return !current || id === current;
  }

  function update() {
    window.clearTimeout(timer);

    if (!activity || performance.now() >= activity.expires || !matchesChannel(activity.id)) {
      return clear();
    }

    if (!isEnabled()) {
      hideOverlay();
      return;
    }

    const player = mainPlayer();
    if (!overlay || !overlay.attached(player)) {
      overlay?.remove();
      overlay = player ? mountOverlay(player) : undefined;
    }

    overlay?.update(activity.start, activity.source, activity.quality);
    timer = window.setTimeout(update, 500);
  }

  window.addEventListener('pagehide', clear);
  document.addEventListener('fullscreenchange', () => {
    if (activity && isEnabled()) update();
  });

  return {
    setEnabled(value: boolean) {
      enabled = value;
      if (!value) {
        hideOverlay();
      } else if (activity) {
        update();
      }
    },

    report({ id, state, source, quality }: Activity) {
      if (!matchesChannel(id)) return;
      if (state === 'idle') return clear();

      const now = performance.now();
      activity = {
        id,
        start: activity?.id === id ? activity.start : now,
        expires: now + 12000,
        source: source ?? activity?.source,
        quality: quality ?? activity?.quality,
      };

      if (isEnabled()) update();
    },
  };
}
