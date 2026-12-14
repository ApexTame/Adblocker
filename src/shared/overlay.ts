import { formatTime } from './format.ts';

declare const OVERLAY_HTML: string;
declare const OVERLAY_CSS: string;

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
  const repositioned = getComputedStyle(player).position === 'static';
  const previousPosition = player.style.position;
  if (repositioned) {
    player.dataset.twitchAdPosition = '';
    player.style.position = 'relative';
  }
  player.append(host);

  return {
    attached: (target?: HTMLElement) => target === player && host.parentElement === player,
    update(start: number) {
      const elapsed = formatTime(Math.floor((performance.now() - start) / 1000));
      if (time && time.textContent !== elapsed) time.textContent = elapsed;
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
