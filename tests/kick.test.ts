import assert from 'node:assert/strict';
import test from 'node:test';
import { extractKickChannelProfile } from '../src/api/Kick/channel.ts';
import { createLiveAdSource } from '../src/api/Kick/liveSource.ts';
import { createVodAdSource } from '../src/api/Kick/vodSource.ts';
import {
  getKickRoute,
  isKickUrl,
  isTrustedKickAvatarUrl,
  kickChannelFromUrl,
  normalizeKickChannelSlug,
  resolveKickAvatarUrl,
} from '../src/platforms/Kick/channel.ts';
import { isKickPlaybackEndpoint } from '../src/platforms/Kick/playback/playbackInterceptor.ts';
import { rewriteKickAds } from '../src/platforms/Kick/playback/playlist.ts';
import { KICK_AD_DOMAINS } from '../src/platforms/Kick/playback/types.ts';

test('Kick route, URL, and avatar validation match live channels, VODs, and trusted hosts', () => {
  assert.equal(isKickUrl('https://kick.com/streamer'), true);
  assert.equal(isKickUrl('https://www.twitch.tv/streamer'), false);
  assert.equal(kickChannelFromUrl('https://kick.com/Streamer_1'), 'streamer_1');
  assert.equal(kickChannelFromUrl('https://kick.com/Streamer_1/videos/abc-123'), 'streamer_1');
  assert.equal(kickChannelFromUrl('https://kick.com/browse'), undefined);
  assert.deepEqual(getKickRoute('/streamer/videos/vid-9'), {
    kind: 'vod',
    channelSlug: 'streamer',
    videoId: 'vid-9',
  });
  assert.equal(normalizeKickChannelSlug('https://kick.com/@Demo-One/extra'), 'demo-one');
  assert.equal(
    isTrustedKickAvatarUrl('https://files.kick.com/images/user/1/profile_image.webp'),
    true,
  );
  assert.equal(isTrustedKickAvatarUrl('https://evil.example/avatar.png'), false);
  assert.equal(
    resolveKickAvatarUrl('/img/default-profile-pictures/default-avatar-2.webp'),
    'https://kick.com/img/default-profile-pictures/default-avatar-2.webp',
  );
  assert.equal(
    resolveKickAvatarUrl('//files.kick.com/images/user/1/profile_image.webp'),
    'https://files.kick.com/images/user/1/profile_image.webp',
  );
  assert.equal(resolveKickAvatarUrl('https://evil.example/avatar.png'), undefined);
  assert.deepEqual(
    extractKickChannelProfile({
      slug: 'demo_one',
      user: {
        username: 'DemoOne',
        profile_pic: 'https://files.kick.com/images/user/1/profile_image/a.webp',
      },
    }),
    {
      channel: 'demo_one',
      displayName: 'DemoOne',
      avatar: 'https://files.kick.com/images/user/1/profile_image/a.webp',
    },
  );
  assert.deepEqual(
    extractKickChannelProfile(
      { data: { profile_picture: '/img/default-profile-pictures/default-avatar-1.webp' } },
      'demo_two',
    ),
    {
      channel: 'demo_two',
      avatar: 'https://kick.com/img/default-profile-pictures/default-avatar-1.webp',
    },
  );
  assert.equal(
    isKickPlaybackEndpoint(new URL('https://web.kick.com/api/v1/stream/42/playback')),
    true,
  );
  assert.equal(isKickPlaybackEndpoint(new URL('https://kick.com/api/v2/channels/demo')), false);
});

test('rewriteKickAds trims leading VOD pre-roll segments and adjusts HLS sequence counters', () => {
  const source = 'https://stream.kick.com/ivs/v1/123/media/hls/1080p.m3u8';
  const playlist = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:5.0,',
    'https://pubads.g.doubleclick.net/ad/seg1.ts',
    '#EXTINF:4.0,',
    'https://stream.kick.com/ivs/v1/123/media/hls/seg0.ts',
    '#EXT-X-ENDLIST',
  ].join('\n');

  const result = rewriteKickAds(playlist, source, KICK_AD_DOMAINS);
  assert.equal(result.segments.length, 1);
  assert.equal(result.segments[0]?.id, 'pubads.g.doubleclick.net/ad/seg1.ts');
  assert.ok(!result.playlist.includes('doubleclick.net'));
  assert.ok(result.playlist.includes('#EXT-X-MEDIA-SEQUENCE:1'));
  assert.ok(result.playlist.includes('#EXT-X-DISCONTINUITY-SEQUENCE:1'));
  assert.ok(result.playlist.includes('seg0.ts'));
});

test('rewriteKickAds marks mid-roll or separate-audio ad segments with #EXT-X-GAP and version 8', () => {
  const source = 'https://stream.kick.com/ivs/v1/123/media/hls/1080p.m3u8';
  const playlist = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXTINF:4.0,',
    'https://stream.kick.com/ivs/v1/123/media/hls/seg0.ts',
    '#EXTINF:6.0,',
    'https://imasdk.googleapis.com/ad/midroll.ts',
    '#EXTINF:4.0,',
    'https://stream.kick.com/ivs/v1/123/media/hls/seg1.ts',
  ].join('\n');

  const result = rewriteKickAds(playlist, source, KICK_AD_DOMAINS);
  assert.equal(result.segments.length, 1);
  assert.ok(result.playlist.includes('#EXT-X-VERSION:8'));
  assert.ok(result.playlist.includes('#EXT-X-GAP\nhttps://imasdk.googleapis.com/ad/midroll.ts'));

  const preserved = rewriteKickAds(playlist, source, KICK_AD_DOMAINS, true);
  assert.equal(preserved.segments.length, 0);
  assert.ok(preserved.playlist.includes('#EXT-X-GAP'));
});

test('createLiveAdSource resolves clean live-video.net masters and rejects dirty or untrusted playlists', async () => {
  const masterUrl = 'https://fa723fc1b171.us-west-2.playback.live-video.net/api/video/v1/demo.m3u8';
  const fetchClean: typeof fetch = async () =>
    new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000\n1080p/index.m3u8', {
      status: 200,
    });
  const resolveClean = createLiveAdSource(fetchClean, async () => ({
    id: 1,
    user_id: 2,
    slug: 'demo',
    playback_url: masterUrl,
    livestream: { session_title: 'Live' },
  }));

  const live = await resolveClean('demo', new AbortController().signal);
  assert.equal(live?.address, masterUrl);
  assert.ok(
    live?.playlist.includes(
      'https://fa723fc1b171.us-west-2.playback.live-video.net/api/video/v1/1080p/index.m3u8',
    ),
  );

  const fetchDirty: typeof fetch = async () =>
    new Response('#EXTM3U\n#EXT-X-CUE-OUT:30\n#EXT-X-STREAM-INF:BANDWIDTH=6000000\n1080p.m3u8', {
      status: 200,
    });
  const resolveDirty = createLiveAdSource(fetchDirty, async () => ({
    id: 1,
    user_id: 2,
    slug: 'demo',
    playback_url: masterUrl,
    livestream: { session_title: 'Live' },
  }));
  assert.equal(await resolveDirty('demo', new AbortController().signal), undefined);
});

test('rewriteKickAds marks CloudFront MediaTailor VOD ad segments while preserving stream.kick.com content', () => {
  const source =
    'https://d26yk4zpyhjeeq.cloudfront.net/v1/manifest/abc123/production-kick-vod/sess-1/0.m3u8';
  const playlist = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-PLAYLIST-TYPE:EVENT',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:2.0,',
    '../../../../segment/abc123/production-kick-vod/sess-1/0/0',
    '#EXTINF:2.0,',
    '../../../../segment/abc123/production-kick-vod/sess-1/0/1',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:12.5,',
    'https://stream.kick.com/0ad6/ivs/v1/1962/chan/2026/12/13/media/hls/1080p60/0.ts',
  ].join('\n');

  const result = rewriteKickAds(playlist, source, KICK_AD_DOMAINS);
  assert.equal(result.segments.length, 2);
  assert.equal(
    result.segments[0]?.id,
    'd26yk4zpyhjeeq.cloudfront.net/v1/segment/abc123/production-kick-vod/sess-1/0/0',
  );
  assert.ok(result.playlist.includes('#EXT-X-VERSION:8'));
  assert.ok(
    result.playlist.includes(
      '#EXT-X-GAP\n../../../../segment/abc123/production-kick-vod/sess-1/0/0',
    ),
  );
  assert.ok(
    !result.playlist.includes(
      '#EXT-X-GAP\nhttps://stream.kick.com/0ad6/ivs/v1/1962/chan/2026/12/13/media/hls/1080p60/0.ts',
    ),
  );
});

test('createVodAdSource derives clean master.m3u8 from VOD thumbnail, DVR, or MediaTailor manifest URLs', async () => {
  const derivedMaster = 'https://stream.kick.com/ivs/v1/999/2026/media/hls/master.m3u8';
  const resolveVod = createVodAdSource(async (input) => {
    assert.equal(String(input), derivedMaster);
    return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000\n1080p.m3u8', {
      status: 200,
    });
  });

  const result = await resolveVod(
    'demo',
    { video_id: 'vid-1' },
    { thumbnail: 'https://stream.kick.com/ivs/v1/999/2026/media/thumbnails/thumb0.jpg' },
    'vid-1',
    new AbortController().signal,
  );
  assert.equal(result?.address, derivedMaster);

  const manifestUrl = 'https://web.kick.com/api/v1/stream/manifest.m3u8?init=tok';
  const variantUrl =
    'https://d26yk4zpyhjeeq.cloudfront.net/v1/manifest/abc123/production-kick-vod/sess-1/0.m3u8';
  const endedMaster = 'https://stream.kick.com/0ad6/ivs/v1/999/2026/media/hls/master.m3u8';
  const resolveEndedVod = createVodAdSource(async (input) => {
    const href = String(input);
    if (href === manifestUrl) {
      return new Response(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000\n${variantUrl}`, {
        status: 200,
      });
    }
    if (href === variantUrl) {
      return new Response(
        [
          '#EXTM3U',
          '#EXT-X-VERSION:3',
          '#EXTINF:2.0,',
          '../../../../segment/abc123/production-kick-vod/sess-1/0/0',
          '#EXTINF:12.5,',
          'https://stream.kick.com/0ad6/ivs/v1/999/2026/media/hls/1080p60/0.ts',
        ].join('\n'),
        { status: 200 },
      );
    }
    assert.equal(href, endedMaster);
    return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000\n1080p.m3u8', {
      status: 200,
    });
  });

  const endedResult = await resolveEndedVod(
    'demo',
    { video_id: 'vid-2' },
    { thumbnail: '', vod: manifestUrl },
    'vid-2',
    new AbortController().signal,
  );
  assert.equal(endedResult?.address, endedMaster);
  assert.equal(endedResult?.inspectedSegments?.length, 1);
});
