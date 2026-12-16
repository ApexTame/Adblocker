import { useState, type ReactNode } from 'react';
import type { PlatformInfo } from '../../shared/platforms.ts';
import type { Settings } from '../../shared/settings.ts';
import { Button } from '../elements/Button.tsx';
import { Card } from '../elements/Card.tsx';
import { Icon } from '../elements/Icon.tsx';
import { Switch } from '../elements/Switch.tsx';
import type { ActiveTab } from '../popup/usePopupState.ts';
import { ChannelCard } from './ChannelCard.tsx';
import { FooterBar } from './FooterBar.tsx';
import { OverlayPreview } from './OverlayPreview.tsx';
import { PlatformHeader } from './PlatformHeader.tsx';
import { ReloadNotice } from './ReloadNotice.tsx';
import { SettingRow } from './SettingRow.tsx';

interface PlatformViewLayoutProps {
  platform: PlatformInfo;
  settings: Settings;
  tab?: ActiveTab | undefined;
  totalBlocked: number;
  active: boolean;
  busy: boolean;
  error: string;
  changed: boolean;
  cardLabel: string;
  idleLabel?: string;
  livePreview?: boolean;
  whitelisted?: boolean;
  onToggleWhitelist?: (() => void) | undefined;
  indicatorId: string;
  indicatorChecked: boolean;
  indicatorDisabled: boolean;
  indicatorDescription: string;
  onToggleIndicator: (checked: boolean) => void;
  previewId: string;
  onReload: () => void;
  onBack: () => void;
  children: ReactNode;
}

export function PlatformViewLayout({
  platform,
  settings,
  tab,
  totalBlocked,
  active,
  busy,
  error,
  changed,
  cardLabel,
  idleLabel,
  livePreview = true,
  whitelisted = false,
  onToggleWhitelist,
  indicatorId,
  indicatorChecked,
  indicatorDisabled,
  indicatorDescription,
  onToggleIndicator,
  previewId,
  onReload,
  onBack,
  children,
}: PlatformViewLayoutProps) {
  const [preview, setPreview] = useState(false);
  const { channel, status } = tab ?? {};

  return (
    <main className="ta-popup">
      <PlatformHeader platform={platform} paused={!active} status={status} onBack={onBack} />

      {preview ? (
        <OverlayPreview live={livePreview} />
      ) : (
        <ChannelCard
          platformName={platform.name}
          {...(idleLabel ? { idleLabel } : {})}
          hasTab={Boolean(tab)}
          channel={channel}
          status={status}
          totalBlocked={totalBlocked}
          whitelisted={whitelisted}
          busy={busy}
          onToggleWhitelist={onToggleWhitelist}
        />
      )}

      <Card label={cardLabel} heading="Protection">
        {children}
        <SettingRow
          icon={<Icon name="shield" />}
          title="Adblocker notification"
          description={indicatorDescription}
        >
          <Switch
            id={indicatorId}
            checked={indicatorChecked}
            disabled={busy || indicatorDisabled}
            onChange={onToggleIndicator}
          />
        </SettingRow>
        <Button
          id={previewId}
          variant="row-accent"
          aria-pressed={preview}
          onClick={() => setPreview(!preview)}
        >
          <Icon name={preview ? 'previewOff' : 'preview'} size={15} />
          {preview ? 'Close preview' : 'Preview notification'}
        </Button>
      </Card>

      <ReloadNotice
        platformName={platform.name}
        error={error}
        showReload={changed}
        canReload={Boolean(tab)}
        busy={busy}
        onReload={onReload}
      />

      <FooterBar settings={settings} status={status} />
    </main>
  );
}
