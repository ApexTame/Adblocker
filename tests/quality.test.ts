import assert from 'node:assert/strict';
import test from 'node:test';
import { closestVariant, variants, resolveMedia } from '../src/platforms/Twitch/playback/hls.ts';

const cdn = 'https://test.playlist.ttvnw.net/';
const master = 'https://usher.ttvnw.net/channel/hls/demo.m3u8';
const target = { url: cdn + 'native.m3u8', codec: 'avc', height: 1080, fps: 60, group: 'source' };

test('a refreshed playlist preserves 1080p60 and the selected codec even with audio first', () => {
  const options = variants(
    [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="mp4a.40.2,hvc1.1",FRAME-RATE=60',
      cdn + 'hevc.m3u8',
      '#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="mp4a.40.2,avc1.4D4020",FRAME-RATE=30',
      cdn + 'slow.m3u8',
      '#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="avc3.4D4020,mp4a.40.2",FRAME-RATE=60',
      cdn + 'fast.m3u8',
    ].join('\n'),
    master,
  );
  assert.equal(closestVariant(options, target)?.url, cdn + 'fast.m3u8');
  assert.equal(closestVariant(options, { ...target, fps: 0 })?.fps, 60);
  assert.equal(closestVariant(options.slice(0, 1), target), undefined);
});

test('incompatible video and audio-only renditions are excluded', () => {
  const options = [
    { ...target, codec: 'av01' },
    { ...target, height: 0 },
    { ...target, height: 480 },
    { ...target, height: 720 },
  ];
  assert.equal(closestVariant(options, target)?.height, 720);
  assert.equal(closestVariant(options.slice(0, 2), target), undefined);
});

test('relative media, map, low latency parts and prefetch resolve against the refreshed playlist', () => {
  const clean = '#EXTM3U\n#EXTINF:2,live\nsegment.ts';
  const text =
    clean +
    '\n#EXT-X-MAP:URI="init.mp4"\n#EXT-X-PART:DURATION=0.5,URI="part.ts"\n#EXT-X-TWITCH-PREFETCH:future.ts';
  const resolved = resolveMedia(text, cdn + 'source.m3u8')!;
  for (const path of ['segment.ts', 'init.mp4', 'part.ts', 'future.ts'])
    assert.ok(resolved.includes(cdn + path));
  assert.equal(resolveMedia(clean.replace('segment.ts', ''), cdn), undefined);
  assert.equal(resolveMedia(clean.replace('live', 'Amazon|ad'), cdn), undefined);
  assert.equal(resolveMedia(clean + '\n#EXT-X-GAP', cdn), undefined);
  assert.throws(() =>
    resolveMedia(clean.replace('segment.ts', 'https://other.example.org/x.ts'), cdn),
  );
});
