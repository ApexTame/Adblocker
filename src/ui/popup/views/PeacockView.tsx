import { useState } from 'react';
import { getPlatformInfo } from '../../../shared/platforms.ts';
import type { PeacockSettings, Settings } from '../../../shared/settings.ts';
import { ChannelCard } from '../../components/ChannelCard.tsx';
import { FooterBar } from '../../components/FooterBar.tsx';
import { OverlayPreview } from '../../components/OverlayPreview.tsx';
import { PlatformHeader } from '../../components/PlatformHeader.tsx';
import { SettingRow } from '../../components/SettingRow.tsx';
import { Button } from '../../elements/Button.tsx';
import { Card } from '../../elements/Card.tsx';
import { Icon } from '../../elements/Icon.tsx';
import { Switch } from '../../elements/Switch.tsx';
import type { ActiveTab } from '../usePopupState.ts';

interface PeacockViewProps {
  settings: Settings;
  tab?: ActiveTab | undefined;
  totalBlocked: number;
  busy: boolean;
  error: string;
  changed: boolean;
  onUpdatePeacock: (patch: Partial<PeacockSettings>) => Promise<boolean>;
  onReload: () => void;
  onBack: () => void;
}

const peacockPlatform = getPlatformInfo('peacock');

export function PeacockView({
  settings,
  tab,
  totalBlocked,
  busy,
  error,
  changed,
  onUpdatePeacock,
  onReload,
  onBack,
}: PeacockViewProps) {
  const [preview, setPreview] = useState(false);
  const { peacock } = settings;
  const { channel, status } = tab ?? {};
  const active = Boolean(peacock.vod || peacock.live);

  return (
    <main className="ta-popup">
      <PlatformHeader platform={peacockPlatform} paused={!active} status={status} onBack={onBack} />

      {preview ? (
        <OverlayPreview live={false} />
      ) : (
        <ChannelCard
          platformName="Peacock"
          idleLabel="No active video"
          hasTab={Boolean(tab)}
          channel={channel}
          status={status}
          totalBlocked={totalBlocked}
          busy={busy}
        />
      )}

      <Card label="Peacock protection options" heading="Protection">
        <SettingRow
          icon={<Icon name="vod" />}
          title="Shows & Movies"
          description="Pre-rolls, mid-rolls & pause ads"
        >
          <Switch
            id="peacock-vod"
            checked={peacock.vod}
            disabled={busy}
            onChange={(vod) => void onUpdatePeacock({ vod })}
          />
        </SettingRow>
        <SettingRow
          icon={<Icon name="stream" />}
          title="Live & Sports"
          description="Pre-rolls & ads on live channels"
        >
          <Switch
            id="peacock-live"
            checked={peacock.live}
            disabled={busy}
            onChange={(live) => void onUpdatePeacock({ live })}
          />
        </SettingRow>
        <SettingRow
          icon={<Icon name="shield" />}
          title="Adblocker notification"
          description={
            active ? 'Show notice on player during ads' : 'Enable Shows & Movies or Live ads first'
          }
        >
          <Switch
            id="peacock-indicator"
            checked={peacock.indicator}
            disabled={busy || !active}
            onChange={(indicator) => void onUpdatePeacock({ indicator })}
          />
        </SettingRow>
        <Button
          id="peacock-preview"
          variant="row-accent"
          aria-pressed={preview}
          onClick={() => setPreview(!preview)}
        >
          <Icon name={preview ? 'previewOff' : 'preview'} size={15} />
          {preview ? 'Close preview' : 'Preview notification'}
        </Button>
      </Card>

      {error && (
        <p className="ta-error" role="alert">
          {error}
        </p>
      )}

      {changed && (
        <div className="ta-notice" role="status">
          <span>Reload Peacock to apply changes</span>
          {tab && (
            <Button variant="primary" onClick={onReload} disabled={busy}>
              <Icon name="reload" size={13} />
              Reload tab
            </Button>
          )}
        </div>
      )}

      <FooterBar settings={settings} status={status} />
    </main>
  );
}
