import { api } from '../../../shared/api.ts';
import { readSettings, type Settings } from '../../../shared/settings.ts';
import { isActivity, type BlockSource } from '../../../shared/types.ts';
import { isTrustedPeacockAvatarUrl, peacockAssetFromUrl } from '../channel.ts';

interface PeacockTabStats {
  channel: string | undefined;
  state: 'ready' | 'blocking';
  source: BlockSource | undefined;
  blocked: number;
}

function fresh(channel?: string): PeacockTabStats {
  return { channel, state: 'ready', source: undefined, blocked: 0 };
}

let stats: PeacockTabStats = fresh(peacockAssetFromUrl(location.href));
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

function syncAsset(): string | undefined {
  const asset = peacockAssetFromUrl(location.href);
  if (stats.channel !== asset) {
    window.clearTimeout(idleTimer);
    idleTimer = undefined;
    stats = fresh(asset);
    reportBadge(0);
  }
  return asset;
}

function pushSettings(): void {
  if (!settings) return;
  const active = settings.platforms.peacock;
  window.postMessage(
    {
      peacockAdblockerSettings: {
        vod: active && settings.peacock.vod,
        live: active && settings.peacock.live,
        indicator: active && settings.peacock.indicator,
      },
    },
    location.origin,
  );
}

async function refresh(): Promise<void> {
  settings = await readSettings();
  syncAsset();
  pushSettings();
}

void refresh();
api.storage.onChanged.addListener((_, area) => {
  if (area === 'local') void refresh();
});
window.addEventListener('pageshow', syncAsset);
window.addEventListener('popstate', syncAsset);
window.navigation?.addEventListener('currententrychange', syncAsset);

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

  if (event.data.peacockAdblockerGetSettings === true) {
    if (settings) pushSettings();
    else void refresh();
    return;
  }

  const activity = event.data.peacockAdblockerActivity;
  if (!isActivity(activity)) return;
  syncAsset();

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

function readPeacockTitleInfo(asset?: string): { avatar?: string; displayName?: string } {
  if (!asset) return {};

  let displayName: string | undefined;
  const rawTitle = document.title.replace(/\s*[-|–]\s*Peacock\s*$/i, '').trim();
  if (rawTitle && rawTitle.toLowerCase() !== 'peacock' && rawTitle.length <= 100) {
    displayName = rawTitle;
  }

  let avatar: string | undefined;
  const candidates = document.querySelectorAll<HTMLImageElement>(
    'img[src*="imageservice.disco.peacocktv.com"]',
  );
  for (const img of candidates) {
    if (isTrustedPeacockAvatarUrl(img.src)) {
      avatar = img.src;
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
  const asset = syncAsset();
  reply({ ...stats, backups: 0, adPlaying: false, ...readPeacockTitleInfo(asset) });
});
