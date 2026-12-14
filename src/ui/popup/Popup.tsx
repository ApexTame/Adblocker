import { useState } from 'react';
import { getPlatformInfo, type PlatformId } from '../../shared/platforms.ts';
import { usePopupState } from './usePopupState.ts';
import { ComingSoonView } from './views/ComingSoonView.tsx';
import { PlatformsHome } from './views/PlatformsHome.tsx';
import { TwitchView } from './views/TwitchView.tsx';

export function Popup() {
  const { settings, tab, totalBlocked, busy, error, changed, update, togglePlatform, reload } =
    usePopupState();
  const [selectedPlatform, setSelectedPlatform] = useState<PlatformId>();

  if (!settings) {
    return (
      <main className="ta-loading" role="status">
        {error || 'Loading…'}
      </main>
    );
  }

  const activePlatform =
    selectedPlatform && settings.platforms[selectedPlatform] ? selectedPlatform : undefined;

  if (activePlatform === 'twitch') {
    return (
      <TwitchView
        settings={settings}
        tab={tab}
        totalBlocked={totalBlocked}
        busy={busy}
        error={error}
        changed={changed}
        onUpdate={update}
        onReload={reload}
        onBack={() => setSelectedPlatform(undefined)}
      />
    );
  }

  if (activePlatform) {
    return (
      <ComingSoonView
        platform={getPlatformInfo(activePlatform)}
        settings={settings}
        onBack={() => setSelectedPlatform(undefined)}
      />
    );
  }

  return (
    <PlatformsHome
      settings={settings}
      hasTwitchTab={Boolean(tab)}
      busy={busy}
      error={error}
      changed={changed}
      onTogglePlatform={(id, enabled) => void togglePlatform(id, enabled)}
      onOpenPlatform={(id) => {
        if (settings.platforms[id]) setSelectedPlatform(id);
      }}
      onReload={reload}
    />
  );
}
