interface CsaiXhrOptions {
  shouldBlock: (url: string) => boolean;
  onBlocked: () => void;
}

export interface NativeXhrMethods {
  nativeOpen: typeof XMLHttpRequest.prototype.open;
  nativeSend: typeof XMLHttpRequest.prototype.send;
}

export function installCsaiXhrBlocker({
  shouldBlock,
  onBlocked,
}: CsaiXhrOptions): NativeXhrMethods {
  const nativeOpen = XMLHttpRequest.prototype.open;
  const nativeSend = XMLHttpRequest.prototype.send;
  const blockedXhrs = new WeakSet<XMLHttpRequest>();

  XMLHttpRequest.prototype.open = function (
    method: string,
    url: string | URL,
    async?: boolean,
    username?: string | null,
    password?: string | null,
  ) {
    if (shouldBlock(String(url))) {
      blockedXhrs.add(this);
    } else {
      blockedXhrs.delete(this);
    }

    return nativeOpen.call(this, method, url, async ?? true, username ?? null, password ?? null);
  };

  XMLHttpRequest.prototype.send = function (body?: Document | XMLHttpRequestBodyInit | null) {
    if (!blockedXhrs.has(this)) {
      return nativeSend.call(this, body);
    }

    blockedXhrs.delete(this);
    onBlocked();

    Object.defineProperties(this, {
      readyState: { value: 4, configurable: true },
      status: { value: 200, configurable: true },
      statusText: { value: 'OK', configurable: true },
      response: { value: '', configurable: true },
      responseText: { value: '', configurable: true },
    });

    queueMicrotask(() => {
      this.dispatchEvent(new Event('readystatechange'));
      this.dispatchEvent(new ProgressEvent('load'));
      this.dispatchEvent(new ProgressEvent('loadend'));
    });
  };

  return { nativeOpen, nativeSend };
}
