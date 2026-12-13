import type { BlockSource, TabStatus } from '../../common/activity.ts';
import { Icon } from './Icon.tsx';
import { SectionCard } from './SectionCard.tsx';
import { StatsGrid } from './StatsGrid.tsx';

const sourceLabels: Record<BlockSource, string> = {
  backup: 'HD Backup',
  archive: 'Archive HD',
  blank: 'Blocking ad',
  csai: 'Blocking ad',
};

interface ChannelCardProps {
  hasTab: boolean;
  channel?: string | undefined;
  status?: TabStatus | undefined;
  totalBlocked: number;
  whitelisted: boolean;
  busy: boolean;
  onToggleWhitelist: () => void;
}

export function ChannelCard({
  hasTab,
  channel,
  status,
  totalBlocked,
  whitelisted,
  busy,
  onToggleWhitelist,
}: ChannelCardProps) {
  const routeState = whitelisted ? 'whitelisted' : (status?.state ?? 'idle');
  const routeLabel = whitelisted
    ? 'Whitelisted'
    : !hasTab
      ? 'Standby'
      : !status
        ? 'Unavailable'
        : status.state === 'off'
          ? 'Video off'
          : status.state === 'blocking'
            ? status.source
              ? sourceLabels[status.source]
              : 'Blocking ads'
            : 'Protected';

  return (
    <SectionCard label="Channel protection">
      <div className="ta-channel-body">
        <div className="ta-channel-top">
          <div className="ta-channel-identity">
            <span className="ta-channel-icon" data-live={Boolean(channel)}>
              <Icon name="channel" size={14} />
            </span>
            <h2 title={channel}>{channel || (hasTab ? 'Twitch' : 'No active stream')}</h2>
          </div>
          <span className="ta-route-chip" data-state={routeState}>
            {routeLabel}
          </span>
        </div>

        <StatsGrid
          blocked={status?.blocked ?? 0}
          backups={status?.backups ?? 0}
          totalBlocked={status?.totalBlocked ?? totalBlocked}
          hasTabStats={Boolean(status)}
        />

        {!hasTab && (
          <p className="ta-channel-hint">Open any Twitch channel to track live ad blocking.</p>
        )}
      </div>

      {channel && (
        <button
          type="button"
          className="ta-card-action"
          data-variant={whitelisted ? 'resume' : 'allow'}
          disabled={busy}
          title="Whitelisting allows video ads on this channel while display ad filtering stays active."
          onClick={onToggleWhitelist}
        >
          <Icon name={whitelisted ? 'protect' : 'allow'} size={15} />
          {whitelisted ? `Resume blocking on ${channel}` : `Allow ads on ${channel}`}
        </button>
      )}
    </SectionCard>
  );
}
