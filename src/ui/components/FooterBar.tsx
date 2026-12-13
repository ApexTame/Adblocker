import { useEffect, useState } from 'react';
import type { TabStatus } from '../../common/activity.ts';
import { api, type Settings } from '../../common/settings.ts';
import { Icon } from './Icon.tsx';

const manifest = api.runtime.getManifest();
const browser = location.protocol === 'moz-extension:' ? 'Firefox' : 'Chromium';

function buildDebugInfo(settings: Settings, status?: TabStatus) {
  const { stream, display, indicator } = settings;
  // Never serialize the tab URL, channel name or whitelist.
  return {
    version: manifest.version,
    browser,
    stream,
    display,
    indicator,
    state: status?.state ?? 'unknown',
    source: status?.source,
    adPlaying: status?.adPlaying,
    blocked: status?.blocked,
    backups: status?.backups,
    totalBlocked: status?.totalBlocked,
  };
}

export function FooterBar({
  settings,
  status,
}: {
  settings: Settings;
  status?: TabStatus | undefined;
}) {
  const [result, setResult] = useState('');

  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => setResult(''), 2500);
    return () => window.clearTimeout(timer);
  }, [result]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(
        JSON.stringify(buildDebugInfo(settings, status), null, 2),
      );
      setResult('Copied');
    } catch {
      setResult('Copy failed');
    }
  }

  return (
    <footer className="ta-footer">
      <button
        type="button"
        className="ta-footer-btn"
        onClick={copy}
        title="Copies version, settings and blocking counts only"
      >
        <Icon name={result === 'Copied' ? 'check' : 'copy'} size={13} />
        <span role="status">{result || 'Copy debug info'}</span>
      </button>
      <span className="ta-version">v{manifest.version}</span>
    </footer>
  );
}
