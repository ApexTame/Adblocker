import { useEffect, useState } from 'react';
import { BlockingBadge } from './BlockingBadge.tsx';
import { Icon } from './Icon.tsx';
import { SectionCard } from './SectionCard.tsx';

export function OverlayPreview() {
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    const start = Date.now();
    const timer = window.setInterval(
      () => setSeconds(Math.floor((Date.now() - start) / 1000)),
      1000,
    );
    return () => window.clearInterval(timer);
  }, []);

  return (
    <SectionCard label="Overlay preview" heading="Player overlay preview">
      <div className="ta-preview-stage">
        <div className="ta-preview-top">
          <BlockingBadge seconds={seconds} sourceLabel="HD Backup" />
        </div>
        <div className="ta-preview-chrome" aria-hidden="true">
          <span className="ta-preview-live">
            <span className="ta-preview-live-dot" />
            LIVE
          </span>
          <span className="ta-preview-quality">1080p60</span>
          <span className="ta-preview-vol">
            <Icon name="volume" size={13} />
          </span>
        </div>
      </div>
    </SectionCard>
  );
}
