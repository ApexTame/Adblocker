import { useEffect, useState } from 'react';
import { Card } from '../elements/Card.tsx';
import { Icon } from '../elements/Icon.tsx';
import { BlockingBadge } from './BlockingBadge.tsx';

export function OverlayPreview({ live = true }: { live?: boolean }) {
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
    <Card label="Notification preview" heading="Notification preview">
      <div className="ta-preview-stage">
        <div className="ta-preview-top">
          <BlockingBadge seconds={seconds} />
        </div>
        <div className="ta-preview-chrome" aria-hidden="true">
          {live ? (
            <span className="ta-preview-live">
              <span className="ta-preview-live-dot" />
              LIVE
            </span>
          ) : (
            <span className="ta-preview-live">PLAYING</span>
          )}
          <span className="ta-preview-quality">{live ? '1080p60' : '1080p'}</span>
          <span className="ta-preview-vol">
            <Icon name="volume" size={13} />
          </span>
        </div>
      </div>
    </Card>
  );
}
