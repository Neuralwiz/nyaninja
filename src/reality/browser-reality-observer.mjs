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
 * cookies, console arguments, or model-authored provenance. A bounded screenshot is held
 * transiently in DO storage until the Mission owner persists it to the private R2 artifact namespace.
 * Event handlers only update in-memory counters; durable writes occur at setup and cleanup, not per event.
 */
export function createBrowserRealityHostObserver({ storage, now = () => Date.now(), getContext = () => null } = {}) {
  if (!storage || typeof storage.put !== 'function' || typeof now !== 'function') {
    throw new Error('BROWSER_REALITY_OBSERVER_DEPENDENCIES_INVALID');
  }

  return async function observeBrowserTab(tab) {
    const context = getContext();
    if (context?.captureScreenshot !== true) return undefined;
    const browserSessionId = tab?.cdp?.sessionId;
    const targetId = tab?.targetId;
    const scope = tab?.scope;
    const hostCdpSessionId = tab?.sessionId;
    if (!bounded(browserSessionId, 200) || !bounded(targetId, 200) ||
        !bounded(scope, 200) || !bounded(hostCdpSessionId, 200) ||
        typeof tab?.send !== 'function' || typeof tab?.on !== 'function') {
      throw new Error('BROWSER_REALITY_OBSERVER_TAB_IDENTITY_UNAVAILABLE');
    }

    const fence = context?.fence;
    const missionBinding = fence && typeof fence.projectId === 'string' && typeof fence.missionId === 'string' &&
      typeof fence.runId === 'string' && typeof fence.attemptId === 'string' && Number.isSafeInteger(fence.generation) &&
      typeof context.stepId === 'string' ? {
        projectId: fence.projectId, missionId: fence.missionId, runId: fence.runId,
        attemptId: fence.attemptId, generation: fence.generation, stepId: context.stepId
      } : null;
    const key = keyFor(browserSessionId, targetId);
    const record = {
      schema: 'nyaninja/browser-reality-observer/v1',
      browserSessionId, targetId, scope, hostCdpSessionId,
      observer: 'host_observer_advisory',
      status: 'observing',
      ...(missionBinding ?? {}),
      startedAt: now(), updatedAt: now(), capturedAt: null,
      pageOrigin: null,
      viewport: null,
      screenshotBase64: null,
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
    });
    listen('Network.loadingFailed', ({ params } = {}) => {
      if (params?.canceled === true) return;
      record.failedNetworkRequestCount += 1;
    });
    listen('Runtime.consoleAPICalled', ({ params } = {}) => {
      record.consoleEventCount += 1;
      const type = typeof params?.type === 'string' && /^[a-z]{1,24}$/.test(params.type)
        ? params.type : 'unknown';
      record.consoleTypes[type] = Math.min(10_000, (record.consoleTypes[type] ?? 0) + 1);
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
      const [metricsResult, screenshotResult] = await Promise.allSettled([
        tab.send('Page.getLayoutMetrics'),
        tab.send('Page.captureScreenshot', { format: 'jpeg', quality: 60, fromSurface: true, captureBeyondViewport: false })
      ]);
      if (metricsResult.status === 'fulfilled') {
        const metrics = metricsResult.value;
        const viewport = metrics?.cssVisualViewport ?? metrics?.layoutViewport;
        if (Number.isSafeInteger(viewport?.clientWidth) && Number.isSafeInteger(viewport?.clientHeight)) {
          record.viewport = { width: viewport.clientWidth, height: viewport.clientHeight };
        } else if (Number.isSafeInteger(viewport?.width) && Number.isSafeInteger(viewport?.height)) {
          record.viewport = { width: viewport.width, height: viewport.height };
        }
      }
      const screenshot = screenshotResult.status === 'fulfilled' ? screenshotResult.value : null;
      if (typeof screenshot?.data === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(screenshot.data) && screenshot.data.length <= 600_000) {
        record.screenshotBase64 = screenshot.data;
      }
      record.capturedAt = new Date(now()).toISOString();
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

export async function deleteBrowserRealityObserverSnapshot({ storage, browserSessionId, targetId, stepId } = {}) {
  if (!storage || typeof storage.get !== 'function' || typeof storage.delete !== 'function' ||
      !bounded(browserSessionId, 200) || !bounded(targetId, 200) || !bounded(stepId, 200)) {
    throw new Error('BROWSER_REALITY_OBSERVER_DELETE_INVALID');
  }
  const key = keyFor(browserSessionId, targetId);
  const current = await storage.get(key);
  if (!current || current.stepId !== stepId) return false;
  await storage.delete(key);
  return true;
}
