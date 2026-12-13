import type { Activity, BlockSource } from '../common/activity.ts';
import { channelFromUrl } from '../common/settings.ts';
import { mountOverlay } from './overlay.ts';

function mainPlayer() {
  let selected: HTMLElement | undefined;
  let area = 0;
  for (const video of document.querySelectorAll('video')) {
    const player = video.closest<HTMLElement>(
      '[data-a-target="video-player"], .video-player, .persistent-player',
    );
    if (!player) continue;
    const size = player.clientWidth * player.clientHeight;
    if (size > area) {
      selected = player;
      area = size;
    }
  }
  return selected;
}

export function shieldAdBreaks() {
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
    window.clearTimeout(timer);
    overlay?.remove();
    overlay = undefined;
    activity = undefined;
  }

  function update() {
    window.clearTimeout(timer);
    if (
      !activity ||
      performance.now() >= activity.expires ||
      channelFromUrl(location.href) !== activity.id
    ) {
      return clear();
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
  return ({ id, state, source, quality }: Activity) => {
    if (id !== channelFromUrl(location.href)) return;
    if (state === 'idle') return clear();
    if (
      !document.documentElement ||
      getComputedStyle(document.documentElement).getPropertyValue('--ta-show-badge').trim() !== '1'
    ) {
      return;
    }
    const now = performance.now();
    activity = {
      id,
      start: activity?.id === id ? activity.start : now,
      expires: now + 12000,
      source: source ?? activity?.source,
      quality: quality ?? activity?.quality,
    };
    update();
  };
}
