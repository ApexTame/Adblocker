const TICK_MS = 500;
const STUCK_MS = 1000;
const MOVED_S = 0.05;
const MIN_GAP_S = 0.05;
const MAX_GAP_S = 30;
const NUDGE_S = 0.05;

export function findGapTarget(buffered: TimeRanges, currentTime: number): number | undefined {
  for (let i = 0; i < buffered.length; i++) {
    const start = buffered.start(i);
    const end = buffered.end(i);
    if (currentTime >= start - MIN_GAP_S && currentTime < end - MIN_GAP_S) {
      return undefined;
    }
    const delta = start - currentTime;
    if (delta >= MIN_GAP_S && delta <= MAX_GAP_S) {
      return Math.min(start + NUDGE_S, end);
    }
  }
  return undefined;
}

// Nudges a playing <video> past a tiny MSE buffer hole when switching between
// native, backup, and archive playlists so playback never stalls silently.
export function startGapJumper() {
  const seen = new WeakMap<HTMLVideoElement, { time: number; ticks: number }>();
  const timer = window.setInterval(() => {
    for (const video of document.querySelectorAll('video')) {
      try {
        if (video.paused || video.seeking || video.ended || video.readyState < 2) {
          seen.delete(video);
          continue;
        }
        const time = video.currentTime;
        const prev = seen.get(video);
        if (!prev || Math.abs(time - prev.time) > MOVED_S) {
          seen.set(video, { time, ticks: 0 });
          continue;
        }
        prev.ticks++;
        if (prev.ticks * TICK_MS < STUCK_MS) continue;
        const target = findGapTarget(video.buffered, time);
        seen.set(video, { time: target ?? time, ticks: 0 });
        if (target !== undefined) video.currentTime = target;
      } catch {
        seen.delete(video);
      }
    }
  }, TICK_MS);
  return () => window.clearInterval(timer);
}
