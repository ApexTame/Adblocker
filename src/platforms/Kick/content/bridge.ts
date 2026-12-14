import { fetchKickChannel } from '../../../api/Kick/channel.ts';
import { api } from '../../../shared/api.ts';
import { readSettings, type Settings } from '../../../shared/settings.ts';
import { isActivity, type BlockSource } from '../../../shared/types.ts';
import { isTrustedKickAvatarUrl, kickChannelFromUrl } from '../channel.ts';

interface KickChannelProfile {
  avatar?: string;
  displayName?: string;
}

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
const channelProfiles = new Map<string, KickChannelProfile>();
const profileRequests = new Map<string, Promise<KickChannelProfile | undefined>>();

function cacheProfile(channel: string, profile: KickChannelProfile): void {
  channelProfiles.set(channel, profile);
  if (channelProfiles.size > 64) {
    const oldest = channelProfiles.keys().next().value;
    if (oldest !== undefined) channelProfiles.delete(oldest);
  }
}

function fetchProfile(channel: string): Promise<KickChannelProfile | undefined> {
  const cached = channelProfiles.get(channel);
  if (cached) return Promise.resolve(cached);

  const pending = profileRequests.get(channel);
  if (pending) return pending;

  const request = fetchKickChannel(channel, AbortSignal.timeout(2_500))
    .then((data) => {
      const rawAvatar = data.user?.profile_pic?.trim();
      const rawName = data.user?.username?.trim();
      const profile: KickChannelProfile = {
        ...(rawAvatar && isTrustedKickAvatarUrl(rawAvatar) ? { avatar: rawAvatar } : {}),
        ...(rawName && rawName.length <= 100 ? { displayName: rawName } : {}),
      };
      cacheProfile(channel, profile);
      return profile;
    })
    .catch(() => undefined)
    .finally(() => {
      profileRequests.delete(channel);
    });

  profileRequests.set(channel, request);
  return request;
}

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
  if (channel && !channelProfiles.has(channel)) {
    void fetchProfile(channel);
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

function readKickChannelProfile(channel?: string): KickChannelProfile {
  if (!channel) return {};

  const cached = channelProfiles.get(channel);
  let avatar = cached?.avatar;
  let displayName = cached?.displayName;

  if (!avatar) {
    const candidates = document.querySelectorAll<HTMLImageElement>(
      [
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
  }

  if (!avatar) {
    const ogImage = document.querySelector<HTMLMetaElement>('meta[property="og:image"]')?.content;
    if (ogImage && ogImage.includes('/images/user/') && isTrustedKickAvatarUrl(ogImage)) {
      avatar = ogImage;
    }
  }

  if (!displayName) {
    for (const heading of document.querySelectorAll<HTMLElement>(
      '#channel-username, [data-testid="channel-username"], main h1',
    )) {
      const text = heading.textContent?.trim();
      if (text && text.toLowerCase() === channel) {
        displayName = text;
        break;
      }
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
  const profile = readKickChannelProfile(channel);
  if (channel && !profile.avatar && !channelProfiles.has(channel)) {
    void fetchProfile(channel).then(() => {
      reply({ ...stats, backups: 0, adPlaying: false, ...readKickChannelProfile(channel) });
    });
    return true;
  }
  reply({ ...stats, backups: 0, adPlaying: false, ...profile });
});
