import type { PlatformInfo } from '../../../shared/platforms.ts';
import type { Settings } from '../../../shared/settings.ts';
import { FooterBar } from '../../components/FooterBar.tsx';
import { PlatformHeader } from '../../components/PlatformHeader.tsx';
import { Card } from '../../elements/Card.tsx';
import { PlatformIcon } from '../../elements/PlatformIcon.tsx';

interface ComingSoonViewProps {
  platform: PlatformInfo;
  settings: Settings;
  onBack: () => void;
}

export function ComingSoonView({ platform, settings, onBack }: ComingSoonViewProps) {
  return (
    <main className="ta-popup">
      <PlatformHeader platform={platform} onBack={onBack} />

      <Card label={`${platform.name} protection`}>
        <div className="ta-placeholder">
          <span className="ta-placeholder-icon">
            <PlatformIcon id={platform.id} active size={28} />
          </span>
          <h2>{platform.name} filters coming soon</h2>
          <p>
            {platform.name} is enabled in your platform list. Ad-blocking filters for{' '}
            {platform.name} will appear here once added.
          </p>
        </div>
      </Card>

      <FooterBar settings={settings} />
    </main>
  );
}
