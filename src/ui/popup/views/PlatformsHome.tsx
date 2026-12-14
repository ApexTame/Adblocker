import { PLATFORMS, type PlatformId } from '../../../shared/platforms.ts';
import type { Settings } from '../../../shared/settings.ts';
import { PlatformCard } from '../../components/PlatformCard.tsx';
import { BrandMark } from '../../elements/BrandMark.tsx';
import { Button } from '../../elements/Button.tsx';
import { Divider } from '../../elements/Divider.tsx';
import { Icon } from '../../elements/Icon.tsx';

interface PlatformsHomeProps {
  settings: Settings;
  hasTwitchTab: boolean;
  busy: boolean;
  error: string;
  changed: boolean;
  onTogglePlatform: (id: PlatformId, enabled: boolean) => void;
  onOpenPlatform: (id: PlatformId) => void;
  onReload: () => void;
}

export function PlatformsHome({
  settings,
  hasTwitchTab,
  busy,
  error,
  changed,
  onTogglePlatform,
  onOpenPlatform,
  onReload,
}: PlatformsHomeProps) {
  return (
    <main className="ta-popup ta-home">
      <header className="ta-home-hero">
        <BrandMark size="lg" />
      </header>

      <Divider label="Platforms" />

      <section className="ta-platform-list" aria-label="Platforms">
        {PLATFORMS.map((platform) => (
          <PlatformCard
            key={platform.id}
            platform={platform}
            enabled={settings.platforms[platform.id]}
            disabled={busy}
            onToggle={(enabled) => onTogglePlatform(platform.id, enabled)}
            onOpen={() => onOpenPlatform(platform.id)}
          />
        ))}
      </section>

      {error && (
        <p className="ta-error" role="alert">
          {error}
        </p>
      )}

      {changed && (
        <div className="ta-notice" role="status">
          <span>Reload Twitch to apply changes</span>
          {hasTwitchTab && (
            <Button variant="primary" onClick={onReload} disabled={busy}>
              <Icon name="reload" size={13} />
              Reload tab
            </Button>
          )}
        </div>
      )}
    </main>
  );
}
