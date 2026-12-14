import { getPlatformInfo, PLATFORMS, type PlatformId } from '../../../shared/platforms.ts';
import type { Settings } from '../../../shared/settings.ts';
import { PlatformCard } from '../../components/PlatformCard.tsx';
import { ReloadNotice } from '../../components/ReloadNotice.tsx';
import { BrandMark } from '../../elements/BrandMark.tsx';
import { Divider } from '../../elements/Divider.tsx';

interface PlatformsHomeProps {
  settings: Settings;
  canReload: boolean;
  changedPlatform?: PlatformId | undefined;
  busy: boolean;
  error: string;
  onTogglePlatform: (id: PlatformId, enabled: boolean) => void;
  onOpenPlatform: (id: PlatformId) => void;
  onReload: () => void;
}

export function PlatformsHome({
  settings,
  canReload,
  changedPlatform,
  busy,
  error,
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

      <ReloadNotice
        platformName={changedPlatform ? getPlatformInfo(changedPlatform).name : undefined}
        error={error}
        showReload={Boolean(changedPlatform)}
        canReload={canReload}
        busy={busy}
        onReload={onReload}
      />
    </main>
  );
}
