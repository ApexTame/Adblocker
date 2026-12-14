import { Button } from '../elements/Button.tsx';
import { Icon } from '../elements/Icon.tsx';

interface ReloadNoticeProps {
  platformName?: string | undefined;
  error: string;
  showReload: boolean;
  canReload: boolean;
  busy: boolean;
  onReload: () => void;
}

export function ReloadNotice({
  platformName,
  error,
  showReload,
  canReload,
  busy,
  onReload,
}: ReloadNoticeProps) {
  return (
    <>
      {error && (
        <p className="ta-error" role="alert">
          {error}
        </p>
      )}

      {showReload && platformName && (
        <div className="ta-notice" role="status">
          <span>Reload {platformName} to apply changes</span>
          {canReload && (
            <Button variant="primary" onClick={onReload} disabled={busy}>
              <Icon name="reload" size={13} />
              Reload tab
            </Button>
          )}
        </div>
      )}
    </>
  );
}
