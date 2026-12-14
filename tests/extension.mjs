import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const directory = resolve('dist/chromium');
const context = await chromium.launchPersistentContext('', {
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || chromium.executablePath(),
  args: ['--disable-extensions-except=' + directory, '--load-extension=' + directory],
});

const master = 'https://usher.ttvnw.net/api/v2/channel/hls/demo.m3u8?token=orig&sig=orig';
const cdn = 'https://test.playlist.ttvnw.net/';
const avatarUrl = 'https://static-cdn.jtvnw.net/jtv_user_pictures/demo-profile_image-70x70.png';
const mockPage = [
  '<div data-a-target="channel-info-content"><img class="tw-image-avatar" src="' +
    avatarUrl +
    '" alt="demo" /><h1>demo</h1></div>',
  '<div data-test-selector="sda-container">Banner</div>',
  '<div data-a-target="shoppable-ad-surface">Shop overlay</div>',
  '<div data-a-target="shoppable-video-card">Quick Shop</div>',
  '<div class="video-player__overlay"><div><span data-a-target="video-ad-label">Ad break</span><span data-a-target="video-ad-countdown"></span></div></div>',
  '<div class="video-player" style="width:800px;height:450px"><video></video><video muted></video></div>',
  '<div id="chat">Chat</div>',
].join('');
const media = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:44\n#EXTINF:2,';
const clean = media + 'live\n' + cdn + 'stream.ts';
const ad = media + 'Amazon|ad\n' + cdn + 'commercial.ts';
let nativeMedia = ad;
let capturedPageTokenReq = null;

await context.route('https://**/*', async (route) => {
  const req = route.request();
  const url = req.url();
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
  const serve = (body, contentType = 'text/plain') => route.fulfill({ body, headers, contentType });
  if (url.startsWith('https://www.twitch.tv/') || url === 'https://example.org/') {
    return serve(mockPage, 'text/html');
  }
  if (url === 'https://gql.twitch.tv/gql') {
    const body = JSON.parse(req.postData() || '{}');
    if (body.variables?.playerType && !req.headers()['authorization']?.includes('backup-check')) {
      if (body.variables.login === 'demo' && body.operationName === 'PlaybackAccessToken') {
        capturedPageTokenReq ??= {
          playerType: body.variables.playerType,
          hasDeviceId: Boolean(req.headers()['x-device-id'] || req.headers()['device-id']),
          hasAuth: Boolean(req.headers()['authorization']),
        };
      }
    }
    if (typeof body.query === 'string' && body.query.includes('videos(')) {
      return serve(
        JSON.stringify({ data: { user: { videos: { edges: [] } } } }),
        'application/json',
      );
    }
    return serve(
      JSON.stringify({
        data: {
          streamPlaybackAccessToken: {
            value: 'tok-' + (body.variables?.playerType || 'backup'),
            signature: 'sig-backup',
          },
        },
      }),
      'application/json',
    );
  }
  if (url.startsWith('https://usher.ttvnw.net/api/v2/channel/hls/demo.m3u8')) {
    const path = url.includes('sig=sig-backup') ? 'fresh' : 'native';
    return serve(
      '#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1280x720,CODECS="avc1.1,mp4a.40.2"\n' +
        cdn +
        path +
        '.m3u8',
    );
  }
  if (url === cdn + 'native.m3u8') return serve(nativeMedia);
  if (url === cdn + 'fresh.m3u8') return serve(clean);
  if (url === avatarUrl) {
    return route.fulfill({
      body: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=',
        'base64',
      ),
      contentType: 'image/png',
    });
  }
  if (url.startsWith('https://edge.ads.twitch.tv/')) {
    return route.abort();
  }
  await route.abort();
});

try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const registrations = () =>
    worker.evaluate(async () =>
      (await chrome.scripting.getRegisteredContentScripts()).map((item) => item.id).sort(),
    );
  for (let i = 0; i < 50 && (await registrations()).length !== 3; i++) await delay(100);
  // Video and display blocking start enabled out of the box (no proxy needed).
  assert.deepEqual(await registrations(), ['bridge', 'display', 'stream']);

  const matchedRules = await worker.evaluate(async () => {
    const matched = [];
    for (const initiator of ['https://www.twitch.tv', 'https://example.org']) {
      for (const url of [
        'https://edge.ads.twitch.tv/v1/ad',
        'https://aax.amazon-adsystem.com/e/dtb.js',
        'https://gql.twitch.tv/gql',
        'https://m.media-amazon.com/ad.mp4',
      ]) {
        const type = url.endsWith('.mp4') ? 'media' : 'script';
        const result = await chrome.declarativeNetRequest.testMatchOutcome({
          url,
          initiator,
          type,
        });
        matched.push(result.matchedRules.map((rule) => rule.ruleId));
      }
    }
    return matched;
  });
  assert.deepEqual(matchedRules, [[1], [1], [], [2], [], [], [], []]);

  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('https://www.twitch.tv/demo');

  // Display filtering hides banners, shoppable cards and empty ad countdowns.
  const banner = page.getByText('Banner');
  assert.equal(await banner.isVisible(), false);
  assert.equal(await page.getByText('Quick Shop').isVisible(), false);
  assert.equal(await page.getByText('Shop overlay').isVisible(), false);
  assert.equal(await page.getByText('Ad break').isVisible(), false);
  assert.equal(await page.getByText('Chat').isVisible(), true);

  // Page GQL PlaybackAccessToken is rewritten to embed without device-id, keeping auth.
  await page.evaluate(async () => {
    await fetch('https://gql.twitch.tv/gql', {
      method: 'POST',
      headers: {
        'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko',
        'X-Device-Id': 'original-device',
        Authorization: 'OAuth user-session',
      },
      body: JSON.stringify({
        operationName: 'PlaybackAccessToken',
        variables: { isLive: true, isVod: false, login: 'demo', playerType: 'site' },
      }),
    });
  });
  assert.deepEqual(capturedPageTokenReq, {
    playerType: 'embed',
    hasDeviceId: false,
    hasAuth: true,
  });

  // CSAI edge.ads.twitch.tv requests are answered locally with empty 200 (fetch + XHR).
  const csaiStatuses = await page.evaluate(async () => {
    const f = (await fetch('https://edge.ads.twitch.tv/v1/ad')).status;
    const x = await new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', 'https://edge.ads.twitch.tv/v1/xhr');
      xhr.onload = () => resolve(xhr.status);
      xhr.send();
    });
    return [f, x];
  });
  assert.deepEqual(csaiStatuses, [200, 200]);

  const fromPage = () =>
    page.evaluate(
      async ([masterUrl, track]) => {
        await fetch(masterUrl);
        return (await fetch(track)).text();
      },
      [master, cdn + 'native.m3u8'],
    );
  assert.equal(await fromPage(), clean);

  // Toolbar badge reflects the blocked ads count on this Twitch tab (2 CSAI + 1 video break = 3).
  const twitchTabId = await worker.evaluate(async () => {
    const tabs = await chrome.tabs.query({ url: 'https://www.twitch.tv/*' });
    return tabs[0]?.id;
  });
  assert.ok(typeof twitchTabId === 'number');
  let toolbarBadge = '';
  for (let i = 0; i < 30; i++) {
    toolbarBadge = await worker.evaluate(
      (tabId) => chrome.action.getBadgeText({ tabId }),
      twitchTabId,
    );
    if (toolbarBadge === '3') break;
    await delay(100);
  }
  assert.equal(toolbarBadge, '3');

  // Bridge reads the channel's jtvnw.net profile picture and display name from the page.
  const counters = await worker.evaluate(
    (tabId) => chrome.tabs.sendMessage(tabId, { type: 'counters' }, { frameId: 0 }),
    twitchTabId,
  );
  assert.equal(counters.avatar, avatarUrl);
  assert.equal(counters.displayName, 'demo');

  // Badge stays hidden by default so viewing is completely unobstructed.
  const badge = page.locator('[data-twitch-ad-overlay="blocking"]');
  assert.equal(await badge.count(), 0);

  const popup = await context.newPage();
  popup.on('pageerror', (error) => errors.push(error.message));
  popup.setDefaultTimeout(5000);
  await popup.goto(worker.url().replace('background.js', 'index.html'));
  await popup.getByText('Platforms').waitFor();
  assert.equal(
    await popup.evaluate(() => getComputedStyle(document.body).backgroundColor),
    'rgb(5, 5, 6)',
  );

  // Platforms home shows Twitch enabled by default and Kick / Peacock disabled until toggled.
  assert.equal(await popup.locator('#platform-twitch').isChecked(), true);
  assert.equal(await popup.locator('#platform-kick').isChecked(), false);
  assert.equal(await popup.locator('#platform-peacock').isChecked(), false);
  assert.equal(await popup.getByRole('button', { name: 'Kick is disabled' }).isDisabled(), true);
  assert.equal(await popup.getByRole('button', { name: 'Peacock is disabled' }).isDisabled(), true);

  // Enabling Kick lets the user click into its detail view and navigate back.
  await popup.locator('#platform-kick').click();
  await popup.waitForSelector('#platform-kick:enabled');
  await popup.getByRole('button', { name: 'Open Kick settings' }).click();
  await popup.getByText('Kick filters coming soon').waitFor();
  await popup.getByRole('button', { name: 'Back to platforms' }).click();
  await popup.locator('#platform-kick').click();
  await popup.waitForSelector('#platform-kick:enabled');

  // Clicking enabled Twitch opens the Twitch detail view without green Active / Protected pills.
  await popup.getByRole('button', { name: 'Open Twitch settings' }).click();
  await popup.getByRole('heading', { name: 'Twitch', level: 1 }).waitFor();
  assert.equal(await popup.getByText('Active', { exact: true }).count(), 0);
  assert.equal(await popup.getByText('Protected', { exact: true }).count(), 0);
  assert.equal(await popup.getByText('Proxy settings').count(), 0);
  await popup.getByText('Adblocker notification').waitFor();
  await popup.getByRole('button', { name: 'Preview notification' }).click();
  await popup.locator('.ta-badge time').waitFor();
  await popup.locator('.ta-badge').getByText('HD').waitFor();
  assert.equal(await popup.locator('.ta-badge svg').count(), 0);
  assert.equal(await popup.locator('.ta-badge-pulse').count(), 0);
  await popup.getByRole('button', { name: 'Close preview' }).click();

  const toggle = async (id) => {
    await popup.locator('#' + id).click();
    await popup.waitForSelector('#' + id + ':enabled');
  };
  // Toggling Adblocker notification ON shows the notice immediately on an already-open tab (no reload needed).
  await toggle('indicator');
  assert.deepEqual(await registrations(), ['bridge', 'display', 'indicator', 'stream']);
  await badge.getByText('Blocking ads').waitFor();
  await page.reload();
  let resetBadge = 'pending';
  for (let i = 0; i < 20; i++) {
    resetBadge = await worker.evaluate(
      (tabId) => chrome.action.getBadgeText({ tabId }),
      twitchTabId,
    );
    if (resetBadge === '') break;
    await delay(100);
  }
  assert.equal(resetBadge, '');
  assert.equal(await fromPage(), clean);
  let postReloadBadge = '';
  for (let i = 0; i < 20; i++) {
    postReloadBadge = await worker.evaluate(
      (tabId) => chrome.action.getBadgeText({ tabId }),
      twitchTabId,
    );
    if (postReloadBadge === '1') break;
    await delay(100);
  }
  assert.equal(postReloadBadge, '1');
  await badge.getByText('Blocking ads').waitFor();
  assert.equal(await badge.evaluate((node) => getComputedStyle(node).pointerEvents), 'none');
  const muted = () =>
    page.locator('video').evaluateAll((nodes) => nodes.map((video) => video.muted));
  assert.deepEqual(await muted(), [false, true]);
  await badge
    .locator('time')
    .getByText(/^0:0[1-9]$/)
    .waitFor();

  // Clean gap between two commercials keeps badge & blocks second ad cleanly.
  nativeMedia = clean;
  await page.evaluate((url) => fetch(url).then((response) => response.text()), cdn + 'native.m3u8');
  await badge.waitFor();
  nativeMedia = ad.replace('Amazon|ad', 'Amazon|second');
  assert.equal(
    await page.evaluate(async (url) => (await fetch(url)).text(), cdn + 'native.m3u8'),
    clean,
  );

  // Worker playlist blocking (including immediately-revoked Blob URL + page catalog lookup).
  const fromWorker = (readMaster) =>
    page.evaluate(
      async ([masterUrl, track]) => {
        const js =
          'onmessage = async ({data}) => {if(data[0]) await fetch(data[0]); postMessage(await (await fetch(data[1])).text())}';
        const url = URL.createObjectURL(new Blob([js], { type: 'application/javascript' }));
        const player = new Worker(url);
        URL.revokeObjectURL(url);
        try {
          return await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('Player worker timed out')), 5000);
            player.onmessage = ({ data }) => {
              clearTimeout(timer);
              resolve(data);
            };
            player.onerror = (event) => reject(new Error(event.message));
            player.postMessage([masterUrl, track]);
          });
        } finally {
          player.terminate();
        }
      },
      [readMaster ? master : null, cdn + 'native.m3u8'],
    );
  assert.equal(await fromWorker(true), clean);
  assert.equal(await fromWorker(false), clean);
  await badge.waitFor();

  // Hermes WebSocket commercial break surfaces badge + player notice even when embed playlist has zero ads.
  await page.reload();
  await page.evaluate(async () => {
    await fetch('https://gql.twitch.tv/gql', {
      method: 'POST',
      headers: { 'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko', 'X-Device-Id': 'dev-1' },
      body: JSON.stringify({
        operationName: 'PlaybackAccessToken',
        variables: { isLive: true, isVod: false, login: 'demo', playerType: 'site' },
      }),
    });
    const ws = new WebSocket('wss://hermes.twitch.tv/v1?clientId=test');
    ws.dispatchEvent(
      new MessageEvent('message', {
        data: JSON.stringify({
          type: 'notification',
          notification: {
            type: 'pubsub',
            pubsub: JSON.stringify({ type: 'commercial', length: 180, scheduled: true }),
          },
        }),
      }),
    );
    ws.close();
  });
  await badge.getByText('Blocking ads').waitFor();
  await badge.getByText('HD').waitFor();
  let hermesBadge = '';
  for (let i = 0; i < 20; i++) {
    hermesBadge = await worker.evaluate(
      (tabId) => chrome.action.getBadgeText({ tabId }),
      twitchTabId,
    );
    if (hermesBadge === '1') break;
    await delay(100);
  }
  assert.equal(hermesBadge, '1');

  // Disabling Video ads + Display ads removes scripts & DNR rules cleanly.
  await toggle('indicator');
  await toggle('display');
  await toggle('stream');
  assert.deepEqual(await registrations(), []);
  assert.deepEqual(
    await worker.evaluate(() => chrome.declarativeNetRequest.getEnabledRulesets()),
    [],
  );
  await page.reload();
  assert.equal(await banner.isVisible(), true);
  assert.equal(await fromPage(), nativeMedia);
  await popup.reload();
  await popup.getByRole('button', { name: 'Open Twitch settings' }).click();
  await popup.getByText('Paused').waitFor();

  // Re-enable both, verify master Twitch platform toggle disables & restores scripts cleanly.
  await toggle('stream');
  await toggle('display');
  assert.deepEqual(await registrations(), ['bridge', 'display', 'stream']);
  await popup.getByRole('button', { name: 'Back to platforms' }).click();
  await toggle('platform-twitch');
  assert.deepEqual(await registrations(), []);
  await toggle('platform-twitch');
  assert.deepEqual(await registrations(), ['bridge', 'display', 'stream']);
  await page.goto('https://example.org/');
  assert.equal(await banner.isVisible(), true);
  let clearedBadge = 'pending';
  for (let i = 0; i < 20; i++) {
    clearedBadge = await worker.evaluate(
      (tabId) => chrome.action.getBadgeText({ tabId }),
      twitchTabId,
    );
    if (clearedBadge === '') break;
    await delay(100);
  }
  assert.equal(clearedBadge, '');
  assert.deepEqual(errors, []);
  console.log(
    'Chromium passed. Zero-proxy GQL pre-roll rewrite, CSAI fetch+XHR block, toolbar badge counter, dark-black popup/overlay UI, page/worker HD backup recovery, settings and origin scope checked.',
  );
} finally {
  await context.close();
}
