import { GQL_URL } from '../../../api/Twitch/gql.ts';
import { isActivity, isAdBlockedEvent, type Activity } from '../../../shared/types.ts';
import type { Catalog } from '../playback/playback.ts';
import { classifyWorkerTarget, extractImportedUrls } from './compat.ts';
import type { NativeXhrMethods } from './xhrBlock.ts';

const MAX_INSPECT_BLOB_BYTES = 2 * 1024 * 1024;
const PATCHED_BLOB_TTL_MS = 10_000;
const SOURCE_REVOKE_GRACE_MS = 1_000;

interface WorkerHookOptions {
  workerSource: string;
  nativeFetch: typeof window.fetch;
  xhr: NativeXhrMethods;
  catalog: Catalog;
  buildStateMessage: () => object;
  onActivity: (activity: Activity) => void;
  onAdBlocked: (kind: 'csai') => void;
}

export interface WorkerHookHandle {
  broadcastState: () => void;
  dispose: () => void;
}

export function installWorkerHook({
  workerSource,
  nativeFetch,
  xhr,
  catalog,
  buildStateMessage,
  onActivity,
  onAdBlocked,
}: WorkerHookOptions): WorkerHookHandle {
  const workers = new Set<Worker>();
  const blobSources = new Map<string, Blob>();
  const pendingRevokes = new Map<string, number>();
  const pendingSourceEvictions = new Map<string, number>();
  const nativeCreateUrl = URL.createObjectURL.bind(URL);
  const nativeRevokeUrl = URL.revokeObjectURL.bind(URL);

  function postState(worker: Worker, message: object): void {
    try {
      worker.postMessage(message);
    } catch {
      workers.delete(worker);
    }
  }

  function broadcastState(target?: Worker): void {
    const message = buildStateMessage();
    if (target) {
      postState(target, message);
      return;
    }
    for (const worker of workers) postState(worker, message);
  }

  function schedulePatchedRevoke(url: string): void {
    const timer = window.setTimeout(() => {
      pendingRevokes.delete(url);
      nativeRevokeUrl(url);
    }, PATCHED_BLOB_TTL_MS);
    pendingRevokes.set(url, timer);
  }

  function flushPendingBlobs(): void {
    for (const [url, timer] of pendingRevokes) {
      window.clearTimeout(timer);
      nativeRevokeUrl(url);
    }
    pendingRevokes.clear();
    for (const timer of pendingSourceEvictions.values()) {
      window.clearTimeout(timer);
    }
    pendingSourceEvictions.clear();
    blobSources.clear();
  }

  // Twitch creates its player worker from a Blob and may revoke the URL immediately.
  // Keep a bounded map of JS blobs and defer revoking patched worker URLs so chained wrappers stay valid.
  URL.createObjectURL = (value) => {
    const url = nativeCreateUrl(value);
    if (value instanceof Blob && (!value.type || /javascript|ecmascript/i.test(value.type))) {
      const staleEviction = pendingSourceEvictions.get(url);
      if (staleEviction !== undefined) {
        window.clearTimeout(staleEviction);
        pendingSourceEvictions.delete(url);
      }
      blobSources.set(url, value);
      if (blobSources.size > 40) {
        const oldest = blobSources.keys().next().value;
        if (oldest !== undefined) blobSources.delete(oldest);
      }
    }
    return url;
  };

  URL.revokeObjectURL = (url) => {
    const key = String(url);
    if (blobSources.has(key) && !pendingSourceEvictions.has(key)) {
      const timer = window.setTimeout(() => {
        pendingSourceEvictions.delete(key);
        blobSources.delete(key);
      }, SOURCE_REVOKE_GRACE_MS);
      pendingSourceEvictions.set(key, timer);
    }
    nativeRevokeUrl(url);
  };

  function readBlobTextSync(url: string, fallbackBlob?: Blob): string | undefined {
    if (fallbackBlob && fallbackBlob.size > MAX_INSPECT_BLOB_BYTES) return undefined;

    const readDirect = (targetUrl: string): string | undefined => {
      try {
        const req = new XMLHttpRequest();
        xhr.nativeOpen.call(req, 'GET', targetUrl, false);
        xhr.nativeSend.call(req, null);
        if (
          req.status === 200 ||
          (req.status === 0 && typeof req.responseText === 'string' && req.responseText.length > 0)
        ) {
          return req.responseText;
        }
      } catch {
        // Unreadable or already-revoked blob URL.
      }
      return undefined;
    };

    const direct = readDirect(url);
    if (direct !== undefined) return direct;

    if (!fallbackBlob) return undefined;
    const tempUrl = nativeCreateUrl(fallbackBlob);
    try {
      return readDirect(tempUrl);
    } finally {
      nativeRevokeUrl(tempUrl);
    }
  }

  function attachBridge(worker: Worker): void {
    worker.addEventListener(
      'message',
      (event) => {
        const activity = event.data?.twitchAdblockerActivity;
        if (isActivity(activity)) {
          event.stopImmediatePropagation();
          onActivity(activity);
          return;
        }

        const adBlocked = event.data?.twitchAdblockerAdBlocked;
        if (isAdBlockedEvent(adBlocked)) {
          event.stopImmediatePropagation();
          onAdBlocked(adBlocked.kind);
          return;
        }

        const gqlReq = event.data?.twitchAdblockerGql;
        if (gqlReq && typeof gqlReq === 'object' && event.ports[0]) {
          event.stopImmediatePropagation();
          const port = event.ports[0];

          void nativeFetch(GQL_URL, {
            method: 'POST',
            headers: gqlReq.headers,
            body: gqlReq.body,
            credentials: 'omit',
            cache: 'no-store',
          })
            .then(async (res) => ({ status: res.status, body: await res.text() }))
            .catch(() => ({ status: 0, body: '' }))
            .then((result) => {
              port.postMessage(result);
              port.close();
            });
          return;
        }

        const key = event.data?.twitchAdblockerPlaylist;
        const reply = event.ports[0];
        if (typeof key !== 'string' || !reply) return;

        event.stopImmediatePropagation();
        const match = catalog.get(key);
        reply.postMessage(
          match
            ? { channel: match.channel, target: match.target, masterUrl: match.masterUrl }
            : undefined,
        );
        reply.close();
      },
      true,
    );
  }

  window.Worker = new Proxy(window.Worker, {
    construct(WorkerCtor, args, target) {
      const rawUrl = args[0] !== undefined ? String(args[0]) : '';
      const options = args[1] as WorkerOptions | undefined;
      if (!rawUrl || options?.type === 'module') {
        return Reflect.construct(WorkerCtor, args, target);
      }

      const capturedBlob = rawUrl.startsWith('blob:') ? blobSources.get(rawUrl) : undefined;
      let sourceText: string | undefined;
      let nestedSourceText: string | undefined;

      if (rawUrl.startsWith('blob:')) {
        sourceText = readBlobTextSync(rawUrl, capturedBlob);
        if (sourceText === undefined) {
          return Reflect.construct(WorkerCtor, args, target);
        }

        const nestedBlobUrl = extractImportedUrls(sourceText).find((imported) =>
          imported.startsWith('blob:'),
        );
        if (nestedBlobUrl) {
          nestedSourceText = readBlobTextSync(nestedBlobUrl, blobSources.get(nestedBlobUrl));
        }
      }

      const decision = classifyWorkerTarget(
        rawUrl,
        options,
        sourceText,
        location.href,
        nestedSourceText,
      );

      if (decision.action === 'ignore') {
        return Reflect.construct(WorkerCtor, args, target);
      }

      const patchedBlob =
        decision.action === 'patch-blob'
          ? new Blob([workerSource, '\n', capturedBlob ?? decision.sourceText], {
              type: 'text/javascript',
            })
          : new Blob(
              [workerSource, '\nimportScripts(', JSON.stringify(decision.scriptUrl), ');\n'],
              { type: 'text/javascript' },
            );
      const patchedUrl = nativeCreateUrl(patchedBlob);

      try {
        const worker: Worker = Reflect.construct(
          WorkerCtor,
          [patchedUrl, ...args.slice(1)],
          target,
        );
        schedulePatchedRevoke(patchedUrl);
        workers.add(worker);

        const nativeTerminate = worker.terminate.bind(worker);
        worker.terminate = () => {
          workers.delete(worker);
          nativeTerminate();
        };

        broadcastState(worker);
        attachBridge(worker);
        return worker;
      } catch {
        nativeRevokeUrl(patchedUrl);
        return Reflect.construct(WorkerCtor, args, target);
      }
    },
  });

  return {
    broadcastState: () => broadcastState(),
    dispose() {
      flushPendingBlobs();
      workers.clear();
    },
  };
}
