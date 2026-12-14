import { useState } from 'react';
import { getPlatformInfo } from '../../../shared/platforms.ts';
import type { Settings } from '../../../shared/settings.ts';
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

interface TwitchViewProps {
  settings: Settings;
  tab?: ActiveTab | undefined;
  totalBlocked: number;
  busy: boolean;
  error: string;
  changed: boolean;
  onUpdate: (patch: Partial<Settings>) => Promise<boolean>;
  onReload: () => void;
  onBack: () => void;
}

const twitchPlatform = getPlatformInfo('twitch');

export function TwitchView({
  settings,
  tab,
  totalBlocked,
  busy,
  error,
  changed,
  onUpdate,
  onReload,
  onBack,
}: TwitchViewProps) {
  const [preview, setPreview] = useState(false);
  const { channel, status } = tab ?? {};
  const whitelisted = Boolean(channel && settings.whitelist.includes(channel));
  const video = Boolean(settings.stream && !whitelisted);
  const active = Boolean(settings.display || video);

  return (
    <main className="ta-popup">
      <PlatformHeader platform={twitchPlatform} paused={!active} status={status} onBack={onBack} />

      {preview ? (
        <OverlayPreview />
      ) : (
        <ChannelCard
          hasTab={Boolean(tab)}
          channel={channel}
          status={status}
          totalBlocked={totalBlocked}
          whitelisted={whitelisted}
          busy={busy}
          onToggleWhitelist={() => {
            if (!channel) return;
            void onUpdate({
              whitelist: whitelisted
                ? settings.whitelist.filter((name) => name !== channel)
                : [...settings.whitelist, channel],
            });
          }}
        />
      )}

      <Card label="Protection options" heading="Protection">
        <SettingRow
          icon={<Icon name="stream" />}
          title="Video ads"
          description="Pre-rolls, mid-rolls & VODs"
        >
          <Switch
            id="stream"
            checked={settings.stream}
            disabled={busy}
            onChange={(stream) => void onUpdate({ stream })}
          />
        </SettingRow>
        <SettingRow
          icon={<Icon name="display" />}
          title="Display ads"
          description="Banners, skins & overlays"
        >
          <Switch
            id="display"
            checked={settings.display}
            disabled={busy}
            onChange={(display) => void onUpdate({ display })}
          />
        </SettingRow>
        <SettingRow
          icon={<Icon name="shield" />}
          title="Adblocker notification"
          description={
            settings.stream ? 'Show notice on player during ads' : 'Enable video ads first'
          }
        >
          <Switch
            id="indicator"
            checked={settings.indicator}
            disabled={busy || !settings.stream}
            onChange={(indicator) => void onUpdate({ indicator })}
          />
        </SettingRow>
        <Button
          id="preview"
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
          <span>Reload Twitch to apply changes</span>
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
