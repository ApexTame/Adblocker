import { useState } from 'react';
import type { BlockSource, TabStatus } from '../../common/activity.ts';
import { formatChannelName, formatStatCount } from '../../common/format.ts';
import { Icon } from './Icon.tsx';
import { SectionCard } from './SectionCard.tsx';

const sourceLabels: Record<BlockSource, string> = {
  backup: 'HD Backup',
  archive: 'Archive HD',
  blank: 'Blocking ad',
  csai: 'Blocking ad',
  embed: 'Ad prevented',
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
  const [failedAvatar, setFailedAvatar] = useState<string>();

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

  const channelLabel = channel ? formatChannelName(status?.displayName ?? channel) : undefined;
  const avatar = status?.avatar && status.avatar !== failedAvatar ? status.avatar : undefined;
  const count = hasTab ? (status?.blocked ?? 0) : totalBlocked;
  const countLabel = count === 1 ? '1 ad blocked' : `${formatStatCount(count)} ads blocked`;

  return (
    <SectionCard label="Channel protection">
      <div className="ta-channel-body">
        <div className="ta-channel-identity">
          {channelLabel &&
            (avatar ? (
              <img
                className="ta-channel-avatar"
                src={avatar}
                alt=""
                width="34"
                height="34"
                onError={() => setFailedAvatar(avatar)}
              />
            ) : (
              <span className="ta-channel-avatar ta-channel-fallback" aria-hidden="true">
                {channelLabel.charAt(0)}
              </span>
            ))}
          <div className="ta-channel-meta">
            <h2 title={channelLabel}>{channelLabel || (hasTab ? 'Twitch' : 'No active stream')}</h2>
            <span className="ta-channel-sub">{hasTab ? countLabel : `${countLabel} total`}</span>
          </div>
        </div>
        <span className="ta-route-chip" data-state={routeState}>
          {routeLabel}
        </span>
      </div>

      {channel && channelLabel && (
        <button
          type="button"
          className="ta-card-action"
          data-variant={whitelisted ? 'resume' : 'allow'}
          disabled={busy}
          title="Whitelisting allows video ads on this channel while display ad filtering stays active."
          onClick={onToggleWhitelist}
        >
          <Icon name={whitelisted ? 'protect' : 'allow'} size={15} />
          {whitelisted ? `Resume blocking on ${channelLabel}` : `Allow ads on ${channelLabel}`}
        </button>
      )}
    </SectionCard>
  );
}
