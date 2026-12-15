import { createHash } from 'node:crypto';

const PREFIX = 'nyaninja:browser-reality-observer:v1:';
const bounded = (value, max = 240) => typeof value === 'string' && value.length > 0 && value.length <= max;
const keyFor = (browserSessionId, targetId) => PREFIX + createHash('sha256')
  .update(browserSessionId + '\\0' + targetId).digest('hex');

function pageOrigin(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null;
  } catch { return null; }
}

/**
 * Read-only host-side Browser Run observer.
 * Stores only bounded event metadata; never page text, request URLs, headers,
 * cookies, console arguments, screenshots, or model-authored provenance.
 */
export function createBrowserRealityHostObserver({ storage, now = () => Date.now() } = {}) {
  if (!storage || typeof storage.put !== 'function' || typeof now !== 'function') {
    throw new Error('BROWSER_REALITY_OBSERVER_DEPENDENCIES_INVALID');
  }

  return async function observeBrowserTab(tab) {
    const browserSessionId = tab?.cdp?.sessionId;
    const targetId = tab?.targetId;
    const scope = tab?.scope;
    const hostCdpSessionId = tab?.sessionId;
    if (!bounded(browserSessionId, 200) || !bounded(targetId, 200) ||
        !bounded(scope, 200) || !bounded(hostCdpSessionId, 200) ||
        typeof tab?.send !== 'function' || typeof tab?.on !== 'function') {
      throw new Error('BROWSER_REALITY_OBSERVER_TAB_IDENTITY_UNAVAILABLE');
    }

    const key = keyFor(browserSessionId, targetId);
    const record = {
      schema: 'nyaninja/browser-reality-observer/v1',
      browserSessionId, targetId, scope, hostCdpSessionId,
      observer: 'host_observer_advisory',
      status: 'observing',
      startedAt: now(), updatedAt: now(),
      pageOrigin: null,
      navigationCount: 0,
      failedNetworkRequestCount: 0,
      consoleEventCount: 0,
      consoleTypes: {}
    };
    let write = Promise.resolve();
    let closed = false;
    const stops = [];
    const persist = () => {
      record.updatedAt = now();
      const snapshot = structuredClone(record);
      write = write.then(() => storage.put(key, snapshot));
      return write;
    };
    const listen = (method, handler) => {
      const stop = tab.on(method, handler);
      if (typeof stop === 'function') stops.push(stop);
    };

    listen('Page.frameNavigated', ({ params } = {}) => {
      const frame = params?.frame;
      if (!frame || frame.parentId) return;
      const origin = pageOrigin(frame.url);
      if (origin) record.pageOrigin = origin;
      record.navigationCount += 1;
      void persist().catch(() => { record.status = 'persistence_error'; });
    });
    listen('Network.loadingFailed', ({ params } = {}) => {
      if (params?.canceled === true) return;
      record.failedNetworkRequestCount += 1;
      void persist().catch(() => { record.status = 'persistence_error'; });
    });
    listen('Runtime.consoleAPICalled', ({ params } = {}) => {
      record.consoleEventCount += 1;
      const type = typeof params?.type === 'string' && /^[a-z]{1,24}$/.test(params.type)
        ? params.type : 'unknown';
      record.consoleTypes[type] = Math.min(10_000, (record.consoleTypes[type] ?? 0) + 1);
      void persist().catch(() => { record.status = 'persistence_error'; });
    });

    try {
      await Promise.all([
        tab.send('Page.enable'),
        tab.send('Network.enable'),
        tab.send('Runtime.enable')
      ]);
      await persist();
    } catch (error) {
      for (const stop of stops) { try { stop(); } catch {} }
      throw error;
    }

    return async () => {
      if (closed) return;
      closed = true;
      for (const stop of stops) { try { stop(); } catch {} }
      record.status = record.status === 'persistence_error' ? record.status : 'closed';
      await persist();
    };
  };
}

export async function readBrowserRealityObserverSnapshot({ storage, browserSessionId, targetId } = {}) {
  if (!storage || typeof storage.get !== 'function' ||
      !bounded(browserSessionId, 200) || !bounded(targetId, 200)) {
    throw new Error('BROWSER_REALITY_OBSERVER_LOOKUP_INVALID');
  }
  return (await storage.get(keyFor(browserSessionId, targetId))) ?? null;
}
