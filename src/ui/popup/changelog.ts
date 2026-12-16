type ChangelogBlock =
  | { kind: 'heading'; level: 1 | 2; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'paragraph'; text: string };

const HEADING_RE = /^(#{1,3})\s+(.+)$/;
const BULLET_RE = /^[-*]\s+(.+)$/;

export function parseChangelog(markdown: string): ChangelogBlock[] {
  const lines = markdown.replaceAll('\r', '').split('\n');
  const blocks: ChangelogBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index]?.trim() ?? '';
    if (!line) {
      index += 1;
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      blocks.push({
        kind: 'heading',
        level: heading[1]?.length === 1 ? 1 : 2,
        text: heading[2]?.trim() ?? '',
      });
      index += 1;
      continue;
    }

    if (BULLET_RE.test(line)) {
      const items: string[] = [];
      while (index < lines.length) {
        const match = BULLET_RE.exec(lines[index]?.trim() ?? '');
        if (!match) break;
        const text = match[1]?.trim() ?? '';
        if (text) items.push(text);
        index += 1;
      }
      if (items.length > 0) blocks.push({ kind: 'list', items });
      continue;
    }

    const paragraph: string[] = [line];
    index += 1;
    while (index < lines.length) {
      const next = lines[index]?.trim() ?? '';
      if (!next || HEADING_RE.test(next) || BULLET_RE.test(next)) break;
      paragraph.push(next);
      index += 1;
    }
    blocks.push({ kind: 'paragraph', text: paragraph.join(' ') });
  }

  return blocks;
}
