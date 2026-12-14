import { formatTime } from '../../shared/format.ts';

interface BlockingBadgeProps {
  seconds?: number;
  sourceLabel?: string;
}

export function BlockingBadge({ seconds = 0, sourceLabel = '' }: BlockingBadgeProps) {
  return (
    <div className="ta-badge" role="status">
      <span className="ta-badge-label">Blocking ads</span>
      <span className="ta-badge-tag" data-role="source" hidden={!sourceLabel}>
        {sourceLabel}
      </span>
      <time aria-hidden="true">{formatTime(seconds)}</time>
    </div>
  );
}
