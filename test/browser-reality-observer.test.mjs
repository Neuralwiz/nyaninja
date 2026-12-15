import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createBrowserRealityHostObserver,
  readBrowserRealityObserverSnapshot
} from '../src/reality/browser-reality-observer.mjs';

function mockStorage() {
  const values = new Map();
  return {
    values,
    writes: 0,
    async put(key, value) { this.writes += 1; values.set(key, structuredClone(value)); },
    async get(key) { return values.has(key) ? structuredClone(values.get(key)) : undefined; },
    async delete(key) { return values.delete(key); }
  };
}

test('host observer records exact Browser Run and tab identity with bounded, non-content telemetry', async () => {
  const storage = mockStorage();
  const handlers = new Map();
  const commands = [];
  const observer = createBrowserRealityHostObserver({ storage, now: () => 1_800_000_000_000, getContext: () => ({ captureScreenshot: true }) });
  const cleanup = await observer({
    cdp: { sessionId: 'browser-run-session-1' },
    targetId: 'target-1',
    scope: 'nyaninja-chat',
    sessionId: 'host-cdp-session-1',
    async send(method) { commands.push(method); if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { clientWidth: 390, clientHeight: 844 } }; if (method === 'Page.captureScreenshot') return { data: 'aGVsbG8=' }; },
    on(method, handler) {
      handlers.set(method, handler);
      return () => handlers.delete(method);
    }
  });

  handlers.get('Page.frameNavigated')({ params: { frame: { url: 'https://example.test/path?token=secret', parentId: undefined } } });
  handlers.get('Network.loadingFailed')({ params: { canceled: false, errorText: 'private detail' } });
  handlers.get('Network.loadingFailed')({ params: { canceled: true } });
  handlers.get('Runtime.consoleAPICalled')({ params: { type: 'error', args: [{ value: 'private console text' }] } });

  await cleanup();
  const snapshot = await readBrowserRealityObserverSnapshot({
    storage, browserSessionId: 'browser-run-session-1', targetId: 'target-1'
  });
  assert.deepEqual(commands.sort(), ['Network.enable', 'Page.captureScreenshot', 'Page.enable', 'Page.getLayoutMetrics', 'Runtime.enable'].sort());
  assert.equal(snapshot.browserSessionId, 'browser-run-session-1');
  assert.equal(snapshot.targetId, 'target-1');
  assert.equal(snapshot.hostCdpSessionId, 'host-cdp-session-1');
  assert.equal(snapshot.pageOrigin, 'https://example.test');
  assert.equal(snapshot.navigationCount, 1);
  assert.equal(snapshot.failedNetworkRequestCount, 1);
  assert.equal(snapshot.consoleEventCount, 1);
  assert.equal(snapshot.consoleTypes.error, 1);
  assert.equal(snapshot.status, 'closed');
  assert.deepEqual(snapshot.viewport, { width: 390, height: 844 });
  assert.equal(snapshot.screenshotBase64, 'aGVsbG8=');
  assert.equal(snapshot.stepId, undefined);
  assert.equal(storage.writes, 2, 'event callbacks must batch writes rather than persist each event');
  assert.equal(JSON.stringify(snapshot).includes('secret'), false);
  assert.equal(JSON.stringify(snapshot).includes('private'), false);
  assert.equal(handlers.size, 0);
});

test('host observer fails closed when exact Browser Run tab provenance is absent', async () => {
  const observer = createBrowserRealityHostObserver({ storage: mockStorage(), getContext: () => ({ captureScreenshot: true }) });
  await assert.rejects(
    observer({ targetId: 'target-1', scope: 'nyaninja-chat', sessionId: 'host-cdp' }),
    /BROWSER_REALITY_OBSERVER_TAB_IDENTITY_UNAVAILABLE/
  );
});

test('host observer binds telemetry and screenshot to the active trusted Mission step', async () => {
  const storage = mockStorage();
  const observer = createBrowserRealityHostObserver({
    storage,
    now: () => 1_800_000_000_000,
    getContext: () => ({
      fence: { projectId: 'p'.repeat(32), missionId: 'mission-1', runId: 'run-1', attemptId: 'attempt-1', generation: 7 },
      stepId: 'browser-step-9', captureScreenshot: true
    })
  });
  const cleanup = await observer({
    cdp: { sessionId: 'browser-run-session-2' }, targetId: 'target-2',
    scope: 'nyaninja-chat', sessionId: 'host-cdp-session-2',
    async send(method) {
      if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { clientWidth: 1280, clientHeight: 720 } };
      if (method === 'Page.captureScreenshot') return { data: 'c2NyZWVuc2hvdA==' };
      return {};
    },
    on() { return () => {}; }
  });
  await cleanup();
  const snapshot = await readBrowserRealityObserverSnapshot({
    storage, browserSessionId: 'browser-run-session-2', targetId: 'target-2'
  });
  assert.equal(snapshot.projectId, 'p'.repeat(32));
  assert.equal(snapshot.missionId, 'mission-1');
  assert.equal(snapshot.runId, 'run-1');
  assert.equal(snapshot.attemptId, 'attempt-1');
  assert.equal(snapshot.generation, 7);
  assert.equal(snapshot.stepId, 'browser-step-9');
  assert.deepEqual(snapshot.viewport, { width: 1280, height: 720 });
  assert.equal(snapshot.screenshotBase64, 'c2NyZWVuc2hvdA==');
});

test('transient observer screenshot can be deleted after durable evidence handoff', async () => {
  const storage = mockStorage();
  const observer = createBrowserRealityHostObserver({ storage, getContext: () => ({ captureScreenshot: true, stepId: 'browser-step-3', fence: { projectId: 'p'.repeat(32), missionId: 'm', runId: 'r', attemptId: 'a', generation: 1 } }) });
  const cleanup = await observer({
    cdp: { sessionId: 'browser-run-session-3' }, targetId: 'target-3',
    scope: 'nyaninja-chat', sessionId: 'host-cdp-session-3',
    async send(method) {
      if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { clientWidth: 800, clientHeight: 600 } };
      if (method === 'Page.captureScreenshot') return { data: 'c2NyZWVu' };
      return {};
    },
    on() { return () => {}; }
  });
  await cleanup();
  assert.ok(await readBrowserRealityObserverSnapshot({
    storage, browserSessionId: 'browser-run-session-3', targetId: 'target-3'
  }));
  const { deleteBrowserRealityObserverSnapshot } = await import('../src/reality/browser-reality-observer.mjs');
  await deleteBrowserRealityObserverSnapshot({
    storage, browserSessionId: 'browser-run-session-3', targetId: 'target-3', stepId: 'browser-step-3'
  });
  assert.equal(await readBrowserRealityObserverSnapshot({
    storage, browserSessionId: 'browser-run-session-3', targetId: 'target-3'
  }), null);
});

test('host observer does not capture ordinary browsing without explicit project-preview opt-in', async () => {
  let sends = 0;
  const observer = createBrowserRealityHostObserver({ storage: mockStorage() });
  const result = await observer({
    cdp: { sessionId: 'browser-run-session-4' }, targetId: 'target-4',
    scope: 'nyaninja-chat', sessionId: 'host-cdp-session-4',
    async send() { sends += 1; },
    on() { return () => {}; }
  });
  assert.equal(result, undefined);
  assert.equal(sends, 0);
});
