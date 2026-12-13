import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { Resvg } from '@resvg/resvg-js';
import { build } from 'esbuild';
import { zipSync } from 'fflate';
import { createManifest } from '../manifest.ts';
import { BlockingBadge } from '../src/ui/components/BlockingBadge.tsx';

async function bundle(path: string, define: Record<string, string> = {}) {
  const result = await build({
    entryPoints: ['src/' + path],
    target: ['chrome120', 'firefox142'],
    bundle: true,
    write: false,
    format: 'iife',
    minify: true,
    legalComments: 'inline',
    define: { 'process.env.NODE_ENV': '"production"', ...define },
  });
  return result.outputFiles[0]!.text;
}

// Both popup previews and in-player views use the same React component. Only
// the popup bundles React; the player updates elapsed time and source in place.
const overlay = renderToStaticMarkup(
  <div className="ta-ui">
    <BlockingBadge />
  </div>,
);

const icon = await readFile('src/assets/icons/mark.svg');
const worker = await bundle('content/worker.ts');

const files: Record<string, Uint8Array> = {
  'page.js': Buffer.from(
    await bundle('content/page.ts', {
      WORKER_SOURCE: JSON.stringify(worker),
      OVERLAY_HTML: JSON.stringify(overlay),
      OVERLAY_CSS: JSON.stringify(await bundle('assets/style/overlay.css')),
    }),
  ),
  'background.js': Buffer.from(await bundle('background/background.ts')),
  'bridge.js': Buffer.from(await bundle('content/bridge.ts')),
  'popup.js': Buffer.from(await bundle('ui/popup/main.tsx')),
  'popup.css': Buffer.from(await bundle('assets/style/popup.css')),
  'popup.html': await readFile('src/ui/popup/popup.html'),
  'stream.css': await readFile('src/assets/style/stream.css'),
  'display.css': await readFile('src/assets/style/display.css'),
  'indicator.css': await readFile('src/assets/style/indicator.css'),
  'rules.json': await readFile('src/background/rules.json'),
};

for (const browser of ['chromium', 'firefox'] as const) {
  const manifest = createManifest(browser);
  for (const [size, path] of Object.entries(manifest.icons)) {
    files[path] ??= new Resvg(icon, { fitTo: { mode: 'width', value: Number(size) } })
      .render()
      .asPng();
  }
  const metadata = JSON.stringify(manifest, null, 2);
  const entries = { ...files, 'manifest.json': Buffer.from(metadata + '\n') };
  for (const [name, buffer] of Object.entries(entries)) {
    const output = 'dist/' + browser + '/' + name;
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, buffer);
  }
  const archive = 'dist/twitch-adblocker-' + browser + '.zip';
  await writeFile(archive, zipSync(entries));
  console.log('Built dist/' + browser + ' and ' + archive);
}
