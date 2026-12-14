import { formatTime } from './format.ts';
import type { BlockSource } from './types.ts';

declare const OVERLAY_HTML: string;
declare const OVERLAY_CSS: string;

const fallbackLabels: Partial<Record<BlockSource, string>> = {
  backup: 'HD',
  archive: 'Archive',
  embed: 'HD',
  live: 'Live',
  vod: 'VOD',
};

let styles: CSSStyleSheet | undefined;

export function mountOverlay(player: HTMLElement, attribute = 'data-twitch-ad-overlay') {
  const host = document.createElement('div');
  host.setAttribute(attribute, 'blocking');
  const shadow = host.attachShadow({ mode: 'open' });
  if (!styles) {
    styles = new CSSStyleSheet();
    styles.replaceSync(OVERLAY_CSS);
  }
  shadow.adoptedStyleSheets = [styles];
  // Only the local, build-time React template is inserted here.
  shadow.innerHTML = OVERLAY_HTML;
  const time = shadow.querySelector('time');
  const sourceEl = shadow.querySelector<HTMLElement>('[data-role="source"]');
  const repositioned = getComputedStyle(player).position === 'static';
  const previousPosition = player.style.position;
  if (repositioned) {
    player.dataset.twitchAdPosition = '';
    player.style.position = 'relative';
  }
  player.append(host);

  return {
    attached: (target?: HTMLElement) => target === player && host.parentElement === player,
    update(start: number, source?: BlockSource, quality?: string) {
      const elapsed = formatTime(Math.floor((performance.now() - start) / 1000));
      if (time && time.textContent !== elapsed) time.textContent = elapsed;
      if (sourceEl) {
        const label = quality ?? (source ? (fallbackLabels[source] ?? '') : '');
        if (sourceEl.textContent !== label) sourceEl.textContent = label;
        sourceEl.hidden = !label;
      }
    },
    remove() {
      host.remove();
      if (repositioned) {
        delete player.dataset.twitchAdPosition;
        player.style.position = previousPosition;
      }
    },
  };
}
