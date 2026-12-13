import { isActivity, isAdBlockedEvent, type BlockSource } from '../common/activity.ts';
import { api, channelFromUrl, readSettings, type Settings } from '../common/settings.ts';

interface ChannelStats {
  channel: string | undefined;
  state: 'ready' | 'blocking';
  source: BlockSource | undefined;
  blocked: number;
  backups: number;
}

function fresh(channel?: string): ChannelStats {
  return { channel, state: 'ready', source: undefined, blocked: 0, backups: 0 };
}

let stats: ChannelStats = fresh();
let settings: Settings | undefined;

function reportBadge(delta = 0) {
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

function syncChannel() {
  const channel = channelFromUrl(location.href);
  if (stats.channel !== channel) {
    stats = fresh(channel);
    reportBadge(0);
  }
  return channel;
}

function pushSettings() {
  if (!settings) return;
  window.postMessage(
    {
      twitchAdblockerSettings: {
        stream: settings.stream,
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

  if (isAdBlockedEvent(event.data.twitchAdblockerAdBlocked)) {
    syncChannel();
    stats.blocked++;
    reportBadge(1);
    return;
  }

  const activity = event.data.twitchAdblockerActivity;
  if (!isActivity(activity)) return;
  const channel = syncChannel();
  if (!channel || activity.id !== channel) return;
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

api.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== api.runtime.id || message?.type !== 'counters') return;
  syncChannel();
  const countdown = document.querySelector(
    ':is([data-a-target="video-player"], .video-player) [data-a-target="video-ad-countdown"]',
  );
  const adPlaying = Boolean(countdown?.textContent?.trim() && countdown.getClientRects().length);
  reply({ ...stats, adPlaying });
});
