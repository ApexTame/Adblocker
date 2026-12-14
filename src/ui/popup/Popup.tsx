import { useState } from 'react';
import type { PlatformId } from '../../shared/platforms.ts';
import { usePopupState } from './usePopupState.ts';
import { KickView } from './views/KickView.tsx';
import { PeacockView } from './views/PeacockView.tsx';
import { PlatformsHome } from './views/PlatformsHome.tsx';
import { TwitchView } from './views/TwitchView.tsx';

export function Popup() {
  const {
    settings,
    tab,
    totalBlocked,
    busy,
    error,
    changedPlatform,
    update,
    updateKick,
    updatePeacock,
    togglePlatform,
    reload,
  } = usePopupState();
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
        tab={tab?.platform === 'twitch' ? tab : undefined}
        totalBlocked={totalBlocked}
        busy={busy}
        error={error}
        changed={changedPlatform === 'twitch'}
        onUpdate={update}
        onReload={reload}
        onBack={() => setSelectedPlatform(undefined)}
      />
    );
  }

  if (activePlatform === 'kick') {
    return (
      <KickView
        settings={settings}
        tab={tab?.platform === 'kick' ? tab : undefined}
        totalBlocked={totalBlocked}
        busy={busy}
        error={error}
        changed={changedPlatform === 'kick'}
        onUpdateKick={updateKick}
        onReload={reload}
        onBack={() => setSelectedPlatform(undefined)}
      />
    );
  }

  if (activePlatform === 'peacock') {
    return (
      <PeacockView
        settings={settings}
        tab={tab?.platform === 'peacock' ? tab : undefined}
        totalBlocked={totalBlocked}
        busy={busy}
        error={error}
        changed={changedPlatform === 'peacock'}
        onUpdatePeacock={updatePeacock}
        onReload={reload}
        onBack={() => setSelectedPlatform(undefined)}
      />
    );
  }

  return (
    <PlatformsHome
      settings={settings}
      canReload={Boolean(changedPlatform && tab?.platform === changedPlatform)}
      changedPlatform={changedPlatform}
      busy={busy}
      error={error}
      onTogglePlatform={(id, enabled) => void togglePlatform(id, enabled)}
      onOpenPlatform={(id) => {
        if (settings.platforms[id]) setSelectedPlatform(id);
      }}
      onReload={reload}
    />
  );
}
