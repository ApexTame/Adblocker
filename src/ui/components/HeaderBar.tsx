import type { TabStatus } from '../../common/activity.ts';

interface HeaderBarProps {
  active: boolean;
  video: boolean;
  status?: TabStatus | undefined;
}

export function HeaderBar({ active, video, status }: HeaderBarProps) {
  const tone = status?.adPlaying
    ? 'alert'
    : status?.state === 'blocking'
      ? 'blocking'
      : active
        ? 'active'
        : 'paused';

  const label = status?.adPlaying
    ? 'Ad playing'
    : status?.state === 'blocking'
      ? 'Blocking'
      : video
        ? 'Active'
        : active
          ? 'Display only'
          : 'Paused';

  return (
    <header className="ta-header">
      <div className="ta-brand">
        <span className="ta-brand-mark">
          <img src="icons/48.png" alt="" width="22" height="22" />
        </span>
        <div className="ta-brand-text">
          <h1>Twitch Adblocker</h1>
        </div>
      </div>
      <span
        className="ta-status-pill"
        data-tone={tone}
        data-active={active && !status?.adPlaying}
        role="status"
      >
        <span className="ta-status-dot" aria-hidden="true" />
        {label}
      </span>
    </header>
  );
}
