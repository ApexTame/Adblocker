import { useState } from 'react';
import { getPlatformInfo } from '../../../shared/platforms.ts';
import type { KickSettings, Settings } from '../../../shared/settings.ts';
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

interface KickViewProps {
  settings: Settings;
  tab?: ActiveTab | undefined;
  totalBlocked: number;
  busy: boolean;
  error: string;
  changed: boolean;
  onUpdateKick: (patch: Partial<KickSettings>) => Promise<boolean>;
  onReload: () => void;
  onBack: () => void;
}

const kickPlatform = getPlatformInfo('kick');

export function KickView({
  settings,
  tab,
  totalBlocked,
  busy,
  error,
  changed,
  onUpdateKick,
  onReload,
  onBack,
}: KickViewProps) {
  const [preview, setPreview] = useState(false);
  const { kick } = settings;
  const { channel, status } = tab ?? {};
  const whitelisted = Boolean(channel && kick.whitelist.includes(channel));
  const videoEnabled = kick.live || kick.vod;
  const active = Boolean(kick.live || kick.vod || kick.endStream || kick.banners);

  return (
    <main className="ta-popup">
      <PlatformHeader platform={kickPlatform} paused={!active} status={status} onBack={onBack} />

      {preview ? (
        <OverlayPreview />
      ) : (
        <ChannelCard
          platformName="Kick"
          hasTab={Boolean(tab)}
          channel={channel}
          status={status}
          totalBlocked={totalBlocked}
          whitelisted={whitelisted}
          busy={busy}
          onToggleWhitelist={() => {
            if (!channel) return;
            void onUpdateKick({
              whitelist: whitelisted
                ? kick.whitelist.filter((name) => name !== channel)
                : [...kick.whitelist, channel],
            });
          }}
        />
      )}

      <Card label="Kick protection options" heading="Protection">
        <SettingRow
          icon={<Icon name="stream" />}
          title="Live ads"
          description="Pre-rolls & scheduled breaks"
        >
          <Switch
            id="kick-live"
            checked={kick.live}
            disabled={busy}
            onChange={(live) => void onUpdateKick({ live })}
          />
        </SettingRow>
        <SettingRow
          icon={<Icon name="vod" />}
          title="VOD ads"
          description="Video ads in past broadcasts"
        >
          <Switch
            id="kick-vod"
            checked={kick.vod}
            disabled={busy}
            onChange={(vod) => void onUpdateKick({ vod })}
          />
        </SettingRow>
        <SettingRow
          icon={<Icon name="endStream" />}
          title="End-of-stream ads"
          description="Ad player shown when a stream ends"
        >
          <Switch
            id="kick-end-stream"
            checked={kick.endStream}
            disabled={busy}
            onChange={(endStream) => void onUpdateKick({ endStream })}
          />
        </SettingRow>
        <SettingRow
          icon={<Icon name="display" />}
          title="Banner ads"
          description="Display banners on Kick"
        >
          <Switch
            id="kick-banners"
            checked={kick.banners}
            disabled={busy}
            onChange={(banners) => void onUpdateKick({ banners })}
          />
        </SettingRow>
        <SettingRow
          icon={<Icon name="shield" />}
          title="Adblocker notification"
          description={
            videoEnabled ? 'Show notice on player during ads' : 'Enable live or VOD ads first'
          }
        >
          <Switch
            id="kick-indicator"
            checked={kick.indicator}
            disabled={busy || !videoEnabled}
            onChange={(indicator) => void onUpdateKick({ indicator })}
          />
        </SettingRow>
        <Button
          id="kick-preview"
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
          <span>Reload Kick to apply changes</span>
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
