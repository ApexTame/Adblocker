import { useState } from 'react';
import { ChannelCard } from '../components/ChannelCard.tsx';
import { FooterBar } from '../components/FooterBar.tsx';
import { HeaderBar } from '../components/HeaderBar.tsx';
import { Icon } from '../components/Icon.tsx';
import { OverlayPreview } from '../components/OverlayPreview.tsx';
import { SectionCard } from '../components/SectionCard.tsx';
import { SettingRow } from '../components/SettingRow.tsx';
import { Switch } from '../components/Switch.tsx';
import { usePopupState } from './usePopupState.ts';

export function Popup() {
  const { settings, tab, totalBlocked, busy, error, changed, update, reload } = usePopupState();
  const [preview, setPreview] = useState(false);
  const { channel, status } = tab ?? {};
  const whitelisted = Boolean(channel && settings?.whitelist.includes(channel));
  const video = Boolean(settings?.stream && !whitelisted);
  const active = Boolean(settings?.display || video);

  if (!settings) {
    return (
      <main className="ta-loading" role="status">
        {error || 'Loading…'}
      </main>
    );
  }

  return (
    <main className="ta-popup">
      <HeaderBar active={active} video={video} status={status} />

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
            void update({
              whitelist: whitelisted
                ? settings.whitelist.filter((name) => name !== channel)
                : [...settings.whitelist, channel],
            });
          }}
        />
      )}

      <SectionCard label="Protection options" heading="Protection">
        <SettingRow
          icon={<Icon name="stream" />}
          title="Video ads"
          description="Pre-rolls, mid-rolls & VODs"
        >
          <Switch
            id="stream"
            checked={settings.stream}
            disabled={busy}
            onChange={(stream) => void update({ stream })}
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
            onChange={(display) => void update({ display })}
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
            onChange={(indicator) => void update({ indicator })}
          />
        </SettingRow>
        <button
          type="button"
          id="preview"
          className="ta-card-action ta-preview-toggle"
          aria-pressed={preview}
          onClick={() => setPreview(!preview)}
        >
          <Icon name={preview ? 'previewOff' : 'preview'} size={15} />
          {preview ? 'Close preview' : 'Preview notification'}
        </button>
      </SectionCard>

      {error && (
        <p className="ta-error" role="alert">
          {error}
        </p>
      )}

      {changed && (
        <div className="ta-notice" role="status">
          <span>Reload Twitch to apply changes</span>
          {tab && (
            <button type="button" className="ta-reload-btn" onClick={reload} disabled={busy}>
              <Icon name="reload" size={13} />
              Reload tab
            </button>
          )}
        </div>
      )}

      <FooterBar settings={settings} status={status} />
    </main>
  );
}
