import type { ReactNode } from 'react';
import changelogMarkdown from '../../../../Changelog.md?raw';
import { api } from '../../../shared/api.ts';
import { Button } from '../../elements/Button.tsx';
import { Icon } from '../../elements/Icon.tsx';
import { parseChangelog } from '../changelog.ts';

const ISSUES_URL = 'https://github.com/ApexTame/StreamAdblocker/issues';
const manifest = api.runtime.getManifest();
const blocks = parseChangelog(changelogMarkdown);

function renderInline(value: string, keyPrefix: string): ReactNode[] {
  return value.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((part, index) => {
    const key = `${keyPrefix}-${index}`;
    if (part.startsWith('`') && part.endsWith('`')) {
      return <code key={key}>{part.slice(1, -1)}</code>;
    }
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={key}>{part.slice(2, -2)}</strong>;
    }
    return part;
  });
}

export function ChangelogView({ onBack }: { onBack: () => void }) {
  return (
    <main className="ta-changelog-page">
      <div className="ta-changelog-body">
        <header className="ta-changelog-header">
          <Button variant="icon" aria-label="Back to platforms" onClick={onBack}>
            <Icon name="back" size={16} />
          </Button>
          <h1>Changelog</h1>
        </header>

        {blocks.length === 0 ? (
          <p>No changelog entries yet.</p>
        ) : (
          blocks.map((block, index) => {
            if (block.kind === 'heading') {
              return block.level === 1 ? (
                <h2 key={index}>{renderInline(block.text, `h1-${index}`)}</h2>
              ) : (
                <h3 key={index}>{renderInline(block.text, `h2-${index}`)}</h3>
              );
            }
            if (block.kind === 'paragraph') {
              return <p key={index}>{renderInline(block.text, `p-${index}`)}</p>;
            }
            return (
              <ul key={index}>
                {block.items.map((item, itemIndex) => (
                  <li key={itemIndex}>{renderInline(item, `li-${index}-${itemIndex}`)}</li>
                ))}
              </ul>
            );
          })
        )}
      </div>

      <footer className="ta-changelog-footer">
        <span className="ta-changelog-version">Stream Adblocker · v{manifest.version}</span>
        <a
          className="ta-changelog-report"
          href={ISSUES_URL}
          target="_blank"
          rel="noopener noreferrer"
        >
          Have Feedback? Report it.
        </a>
      </footer>
    </main>
  );
}
