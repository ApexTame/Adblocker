import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  classifyWorkerTarget,
  isTwitchPlayerWorkerSource,
  isTwitchPlayerWorkerUrl,
  WORKER_SENTINEL,
} from '../src/platforms/Twitch/content/compat.ts';

describe('Twitch worker targeting and compatibility', () => {
  it('identifies Twitch/IVS player worker URLs and skips unrelated workers', () => {
    assert.equal(
      isTwitchPlayerWorkerUrl(
        'https://static.twitchcdn.net/assets/amazon-ivs-wasmworker.min-2c9a8d.js',
      ),
      true,
    );
    assert.equal(
      isTwitchPlayerWorkerUrl('https://player.live-video.net/1.28.0/amazon-ivs-worker.js'),
      true,
    );
    assert.equal(
      isTwitchPlayerWorkerUrl('https://static.twitchcdn.net/assets/sentry-worker.js'),
      false,
    );
    assert.equal(isTwitchPlayerWorkerUrl('https://cdn.example.com/emote-worker.js'), false);
    assert.equal(isTwitchPlayerWorkerUrl('chrome-extension://abcdef/worker.js'), false);
  });

  it('targets Twitch player blobs while ignoring module and third-party workers', () => {
    const twitchBootstrap =
      'importScripts("https://static.twitchcdn.net/assets/amazon-ivs-wasmworker.min-abc.js");';
    assert.equal(isTwitchPlayerWorkerSource(twitchBootstrap), true);
    assert.deepEqual(
      classifyWorkerTarget('blob:https://www.twitch.tv/1', undefined, twitchBootstrap),
      {
        action: 'patch-blob',
        sourceText: twitchBootstrap,
      },
    );

    // Module workers (e.g. modern browser extensions) are never patched.
    assert.deepEqual(
      classifyWorkerTarget('blob:https://www.twitch.tv/2', { type: 'module' }, twitchBootstrap),
      { action: 'ignore' },
    );

    // Non-player extension workers (e.g. chat/emote/WebP decoders) are untouched.
    const emoteWorker =
      'self.onmessage = ({ data }) => { postMessage({ decoded: data.emoteId }); };';
    assert.deepEqual(classifyWorkerTarget('blob:https://www.twitch.tv/3', undefined, emoteWorker), {
      action: 'ignore',
    });

    // Direct Twitch IVS worker URLs are wrapped via importScripts.
    assert.deepEqual(
      classifyWorkerTarget('https://static.twitchcdn.net/assets/amazon-ivs-wasmworker.min-abc.js'),
      {
        action: 'patch-url',
        scriptUrl: 'https://static.twitchcdn.net/assets/amazon-ivs-wasmworker.min-abc.js',
      },
    );
  });

  it('supports outer third-party worker wrappers and guards against double-injecting ours', () => {
    const wrappedByOuter = [
      '/* outer extension wrapper */',
      'const origFetch = self.fetch;',
      'self.fetch = (...args) => origFetch(...args);',
      'importScripts("https://static.twitchcdn.net/assets/amazon-ivs-wasmworker.min-abc.js");',
    ].join('\n');
    assert.deepEqual(
      classifyWorkerTarget('blob:https://www.twitch.tv/outer', undefined, wrappedByOuter),
      { action: 'patch-blob', sourceText: wrappedByOuter },
    );

    const alreadyOurs = `const g=Symbol.for("${WORKER_SENTINEL}");\nimportScripts("https://static.twitchcdn.net/assets/amazon-ivs-wasmworker.min-abc.js");`;
    assert.deepEqual(
      classifyWorkerTarget('blob:https://www.twitch.tv/own', undefined, alreadyOurs),
      { action: 'ignore' },
    );
  });
});
