import { api } from '../../../shared/api.ts';
import { readSettings, type Settings } from '../../../shared/settings.ts';
import { isActivity, isAdBlockedEvent, type BlockSource } from '../../../shared/types.ts';
import { channelFromUrl, isTrustedAvatarUrl } from '../channel.ts';

interface ChannelStats {
  channel: string | undefined;
  state: 'ready' | 'blocking';
  source: BlockSource | undefined;
  blocked: number;
  backups: number;
}

interface ChannelProfile {
  avatar?: string;
  displayName?: string;
}

function fresh(channel?: string): ChannelStats {
  return { channel, state: 'ready', source: undefined, blocked: 0, backups: 0 };
}

let stats: ChannelStats = fresh(channelFromUrl(location.href));
let settings: Settings | undefined;

const subscribedChannels = new Set<string>();
const gqlProfiles = new Map<string, ChannelProfile>();

function isSubscribed(channel?: string): boolean {
  return Boolean(channel && subscribedChannels.has(channel));
}

function reportBadge(delta = 0) {
  const subscribed = isSubscribed(stats.channel);
  try {
    void api.runtime
      .sendMessage({
        type: 'badge',
        blocked: subscribed ? 0 : stats.blocked,
        delta: subscribed ? 0 : delta,
        state: subscribed ? 'subscribed' : stats.state,
        subscribed,
      })
      .catch(() => {});
  } catch {
    // Ignore when extension context reloads.
  }
}

reportBadge(0);

function syncChannel() {
  const channel = channelFromUrl(location.href);
  if (stats.channel !== channel) {
    stats = fresh(channel);
    reportBadge(0);
  }
  return channel;
}

function detectDomSubscribed(channel?: string): boolean {
  if (!channel) return false;
  if (subscribedChannels.has(channel)) return true;
  // Twitch renders manage-sub / resub controls only when the viewer holds an active sub.
  const manageBtn = document.querySelector(
    '[data-a-target="manage-sub-button"], [data-a-target="resub-button"]',
  );
  if (manageBtn && manageBtn.getClientRects().length > 0) {
    subscribedChannels.add(channel);
    stats.state = 'ready';
    stats.source = undefined;
    reportBadge(0);
    window.postMessage({ twitchAdblockerDomSub: { channel, subscribed: true } }, location.origin);
    return true;
  }
  return false;
}

function pushSettings() {
  if (!settings) return;
  const active = settings.platforms.twitch;
  window.postMessage(
    {
      twitchAdblockerSettings: {
        stream: active && settings.stream,
        indicator: active && settings.stream && settings.indicator,
        whitelist: settings.whitelist,
      },
    },
    location.origin,
  );
}

async function refresh() {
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

window.addEventListener('message', (event) => {
  if (event.source !== window || event.origin !== location.origin || !event.data) return;
  if (event.data.twitchAdblockerGetSettings === true) {
    if (settings) pushSettings();
    else void refresh();
    return;
  }

  const profile = event.data.twitchAdblockerProfile;
  if (
    profile &&
    typeof profile === 'object' &&
    typeof profile.channel === 'string' &&
    /^\w{1,25}$/.test(profile.channel)
  ) {
    const channel = profile.channel.toLowerCase();
    const prev = gqlProfiles.get(channel);
    const avatar =
      typeof profile.avatar === 'string' && isTrustedAvatarUrl(profile.avatar)
        ? profile.avatar
        : prev?.avatar;
    const displayName =
      typeof profile.displayName === 'string' &&
      profile.displayName.trim().length > 0 &&
      profile.displayName.trim().length <= 50
        ? profile.displayName.trim()
        : prev?.displayName;
    gqlProfiles.set(channel, {
      ...(avatar ? { avatar } : {}),
      ...(displayName ? { displayName } : {}),
    });
    if (gqlProfiles.size > 64) {
      gqlProfiles.delete(gqlProfiles.keys().next().value!);
    }
    return;
  }

  const subStatus = event.data.twitchAdblockerSubStatus;
  if (
    subStatus &&
    typeof subStatus === 'object' &&
    typeof subStatus.channel === 'string' &&
    /^\w{1,25}$/.test(subStatus.channel) &&
    typeof subStatus.subscribed === 'boolean'
  ) {
    const channel = subStatus.channel.toLowerCase();
    if (subStatus.subscribed) {
      subscribedChannels.add(channel);
      if (subscribedChannels.size > 64) {
        subscribedChannels.delete(subscribedChannels.values().next().value!);
      }
      if (stats.channel === channel) {
        stats.state = 'ready';
        stats.source = undefined;
        stats.blocked = 0;
        reportBadge(0);
      }
    } else if (subscribedChannels.delete(channel) && stats.channel === channel) {
      reportBadge(0);
    }
    return;
  }

  if (isAdBlockedEvent(event.data.twitchAdblockerAdBlocked)) {
    const channel = syncChannel();
    if (isSubscribed(channel)) return;
    stats.blocked++;
    reportBadge(1);
    return;
  }

  const activity = event.data.twitchAdblockerActivity;
  if (!isActivity(activity)) return;
  const channel = syncChannel();
  if (!channel || activity.id !== channel) return;
  if (isSubscribed(channel)) {
    stats.state = 'ready';
    stats.source = undefined;
    reportBadge(0);
    return;
  }
  if (activity.state === 'blocking') {
    let delta = 0;
    if (stats.state !== 'blocking') {
      stats.blocked++;
      delta = 1;
    }
    if (activity.source === 'backup' || activity.source === 'archive') stats.backups++;
    stats.state = 'blocking';
    stats.source = activity.source;
    reportBadge(delta);
  } else {
    const changed = stats.state !== 'ready';
    stats.state = 'ready';
    stats.source = undefined;
    if (changed) reportBadge(0);
  }
});

function readChannelProfile(channel?: string): ChannelProfile {
  if (!channel) return {};

  const cached = gqlProfiles.get(channel);
  let avatar = cached?.avatar;
  let displayName = cached?.displayName;

  if (!displayName) {
    for (const heading of document.querySelectorAll<HTMLElement>(
      '[data-a-target="channel-info-content"] h1, .channel-info-content h1, main h1',
    )) {
      const text = heading.textContent?.trim();
      if (text && text.toLowerCase() === channel) {
        displayName = text;
        break;
      }
    }
  }

  if (!avatar) {
    const altMatches = new Set([channel]);
    if (displayName) altMatches.add(displayName.toLowerCase());

    const selectors = [
      '[data-a-target="channel-info-content"] img[src*="jtvnw.net"]',
      '.channel-info-content img[src*="jtvnw.net"]',
      '.channel-header img[src*="jtvnw.net"]',
      `a[href="/${channel}" i] img[src*="jtvnw.net"]`,
      `a[href="/${channel}/home" i] img[src*="jtvnw.net"]`,
      `a[href="/${channel}/about" i] img[src*="jtvnw.net"]`,
      `img.tw-image-avatar[alt="${channel}" i]`,
      `img[alt="${channel}" i][src*="jtvnw.net"]`,
    ];
    for (const img of document.querySelectorAll<HTMLImageElement>(selectors.join(', '))) {
      if (isTrustedAvatarUrl(img.src)) {
        avatar = img.src;
        break;
      }
    }

    if (!avatar) {
      for (const img of document.querySelectorAll<HTMLImageElement>(
        'main img.tw-image-avatar[src*="jtvnw.net"]',
      )) {
        const alt = img.alt?.trim().toLowerCase();
        if (alt && altMatches.has(alt) && isTrustedAvatarUrl(img.src)) {
          avatar = img.src;
          break;
        }
      }
    }
  }

  if (!avatar) {
    const ogUrl = document
      .querySelector<HTMLMetaElement>('meta[property="og:url"]')
      ?.content?.toLowerCase();
    const ogImage = document.querySelector<HTMLMetaElement>('meta[property="og:image"]')?.content;
    if (ogImage && ogUrl?.endsWith(`/${channel}`) && isTrustedAvatarUrl(ogImage)) {
      avatar = ogImage;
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
  const subscribed = detectDomSubscribed(channel);
  const countdown = document.querySelector(
    ':is([data-a-target="video-player"], .video-player) [data-a-target="video-ad-countdown"]',
  );
  const adPlaying = Boolean(
    !subscribed && countdown?.textContent?.trim() && countdown.getClientRects().length,
  );
  reply({ ...stats, adPlaying, subscribed, ...readChannelProfile(channel) });
});
