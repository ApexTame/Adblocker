import type { PlatformInfo } from '../../shared/platforms.ts';
import { Icon } from '../elements/Icon.tsx';
import { PlatformIcon } from '../elements/PlatformIcon.tsx';
import { Switch } from '../elements/Switch.tsx';

interface PlatformCardProps {
  platform: PlatformInfo;
  enabled: boolean;
  disabled?: boolean | undefined;
  onToggle: (enabled: boolean) => void;
  onOpen: () => void;
}

export function PlatformCard({ platform, enabled, disabled, onToggle, onOpen }: PlatformCardProps) {
  return (
    <div className="ta-platform-card" data-enabled={enabled}>
      <button
        type="button"
        className="ta-platform-trigger"
        disabled={!enabled}
        aria-label={enabled ? `Open ${platform.name} settings` : `${platform.name} is disabled`}
        onClick={onOpen}
      >
        <span className="ta-platform-icon">
          <PlatformIcon id={platform.id} active={enabled} size={22} />
        </span>
        <span className="ta-platform-name">{platform.name}</span>
        {enabled && (
          <span className="ta-platform-chevron" aria-hidden="true">
            <Icon name="chevronRight" size={15} />
          </span>
        )}
      </button>
      <div className="ta-platform-control">
        <Switch
          id={`platform-${platform.id}`}
          checked={enabled}
          disabled={disabled}
          label={`Enable ${platform.name}`}
          onChange={onToggle}
        />
      </div>
    </div>
  );
}
