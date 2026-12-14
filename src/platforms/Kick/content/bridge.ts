import { api } from '../../../shared/api.ts';
import { readSettings, type Settings } from '../../../shared/settings.ts';
import { isActivity, type BlockSource } from '../../../shared/types.ts';
import { isTrustedKickAvatarUrl, kickChannelFromUrl } from '../channel.ts';

interface KickChannelStats {
  channel: string | undefined;
  state: 'ready' | 'blocking';
  source: BlockSource | undefined;
  blocked: number;
}

function fresh(channel?: string): KickChannelStats {
  return { channel, state: 'ready', source: undefined, blocked: 0 };
}

let stats: KickChannelStats = fresh(kickChannelFromUrl(location.href));
let settings: Settings | undefined;
let idleTimer: number | undefined;

function reportBadge(delta = 0): void {
  try {
    void api.runtime
      .sendMessage({
        type: 'badge',
        blocked: stats.blocked,
        delta,
        state: stats.state,
      })
      .catch(() => {});
  } catch {
    // Ignore when extension context reloads.
  }
}

reportBadge(0);

function syncChannel(): string | undefined {
  const channel = kickChannelFromUrl(location.href);
  if (stats.channel !== channel) {
    window.clearTimeout(idleTimer);
    idleTimer = undefined;
    stats = fresh(channel);
    reportBadge(0);
  }
  return channel;
}

function pushSettings(): void {
  if (!settings) return;
  const active = settings.platforms.kick;
  window.postMessage(
    {
      kickAdblockerSettings: {
        live: active && settings.kick.live,
        vod: active && settings.kick.vod,
        endStream: active && settings.kick.endStream,
        banners: active && settings.kick.banners,
        indicator: active && settings.kick.indicator,
        whitelist: settings.kick.whitelist,
      },
    },
    location.origin,
  );
}

async function refresh(): Promise<void> {
  settings = await readSettings();
  syncChannel();
  pushSettings();
}

void refresh();
api.storage.onChanged.addListener((_, area) => {
  if (area === 'local') void refresh();
});
window.addEventListener('pageshow', syncChannel);
window.addEventListener('popstate', syncChannel);
window.navigation?.addEventListener('currententrychange', syncChannel);

function scheduleIdle(): void {
  window.clearTimeout(idleTimer);
  idleTimer = window.setTimeout(() => {
    idleTimer = undefined;
    if (stats.state !== 'ready') {
      stats.state = 'ready';
      stats.source = undefined;
      reportBadge(0);
    }
  }, 6_000);
}

window.addEventListener('message', (event) => {
  if (event.source !== window || event.origin !== location.origin || !event.data) return;

  if (event.data.kickAdblockerGetSettings === true) {
    if (settings) pushSettings();
    else void refresh();
    return;
  }

  const adEvent = event.data.kickAdblockerAdBlocked as { kind?: unknown } | undefined;
  if (adEvent && (adEvent.kind === 'endStream' || adEvent.kind === 'banners')) {
    syncChannel();
    stats.blocked += 1;
    reportBadge(1);
    return;
  }

  const activity = event.data.kickAdblockerActivity;
  if (!isActivity(activity)) return;
  const channel = syncChannel();
  if (channel && activity.id !== channel) return;

  if (activity.state === 'blocking') {
    stats.blocked += 1;
    stats.state = 'blocking';
    stats.source = activity.source;
    reportBadge(1);
    scheduleIdle();
  } else {
    window.clearTimeout(idleTimer);
    idleTimer = undefined;
    const changed = stats.state !== 'ready';
    stats.state = 'ready';
    stats.source = undefined;
    if (changed) reportBadge(0);
  }
});

function readKickChannelProfile(channel?: string): { avatar?: string; displayName?: string } {
  if (!channel) return {};

  let avatar: string | undefined;
  const candidates = document.querySelectorAll<HTMLImageElement>(
    [
      'img[src*="files.kick.com/images/user/"][src*="profile_image"]',
      `a[href="/${channel}" i] img[src*="files.kick.com"]`,
      `img[alt="${channel}" i][src*="files.kick.com"]`,
    ].join(', '),
  );
  for (const img of candidates) {
    if (isTrustedKickAvatarUrl(img.src)) {
      avatar = img.src;
      break;
    }
  }

  if (!avatar) {
    const ogImage = document.querySelector<HTMLMetaElement>('meta[property="og:image"]')?.content;
    if (ogImage && isTrustedKickAvatarUrl(ogImage)) {
      avatar = ogImage;
    }
  }

  let displayName: string | undefined;
  for (const heading of document.querySelectorAll<HTMLElement>(
    '#channel-username, [data-testid="channel-username"], main h1',
  )) {
    const text = heading.textContent?.trim();
    if (text && text.toLowerCase() === channel) {
      displayName = text;
      break;
    }
  }

  return {
    ...(avatar ? { avatar } : {}),
    ...(displayName ? { displayName } : {}),
  };
}

api.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== api.runtime.id || message?.type !== 'counters') return;
  const channel = syncChannel();
  reply({ ...stats, backups: 0, adPlaying: false, ...readKickChannelProfile(channel) });
});
