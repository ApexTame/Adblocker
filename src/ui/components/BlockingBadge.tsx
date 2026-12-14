import { formatTime } from '../../shared/format.ts';

interface BlockingBadgeProps {
  seconds?: number;
}

export function BlockingBadge({ seconds = 0 }: BlockingBadgeProps) {
  return (
    <div className="ta-badge" role="status">
      <span className="ta-badge-label">Blocking ads</span>
      <time aria-hidden="true">{formatTime(seconds)}</time>
    </div>
  );
}
