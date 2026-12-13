import { formatStatCount } from '../../common/format.ts';

interface StatsGridProps {
  blocked: number;
  backups: number;
  totalBlocked: number;
  hasTabStats: boolean;
}

export function StatsGrid({ blocked, backups, totalBlocked, hasTabStats }: StatsGridProps) {
  return (
    <div className="ta-stats" role="group" aria-label="Blocking statistics">
      <div className="ta-stat">
        <span className="ta-stat-value" data-accent={hasTabStats && blocked > 0}>
          {hasTabStats ? formatStatCount(blocked) : '—'}
        </span>
        <span className="ta-stat-label">This tab</span>
      </div>
      <div className="ta-stat">
        <span className="ta-stat-value">{hasTabStats ? formatStatCount(backups) : '—'}</span>
        <span className="ta-stat-label">HD swaps</span>
      </div>
      <div className="ta-stat">
        <span className="ta-stat-value">{formatStatCount(totalBlocked)}</span>
        <span className="ta-stat-label">Total</span>
      </div>
    </div>
  );
}
