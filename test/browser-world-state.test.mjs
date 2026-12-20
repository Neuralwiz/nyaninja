import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserWorldState, compactBrowserWorldObservation } from '../src/adapters/browser/browser-world-state.mjs';
import { createBrowserTools } from '../src/adapters/browser/browser-tools.mjs';

const SHOT = 'A'.repeat(400);
const completed = nyaninja => ({ status: 'completed', result: { type: 'browser_screenshot', mediaType: 'image/jpeg', data: SHOT, nyaninja } });

test('world observations stay bounded, redact secrets and reject superseded tickets', () => {
  const snapshot = {
    url: 'https://example.com/login?token=secret',
    title: 'Sign in',
    totalNodes: 3,
    nodes: [
      { ref: 'e1', role: 'textbox', name: 'Password', visible: true },
      { ref: 'e2', role: 'button', name: 'Continue', visible: true },
      { ref: 'e3', role: 'link', name: 'user@example.com', visible: true }
    ]
  };
  const compact = compactBrowserWorldObservation(snapshot);
  assert.equal(compact.elements.some(item => item.ref === 'e1'), false);
  assert.equal(compact.elements.find(item => item.ref === 'e3').name, '[email]');
  assert.match(compact.digest, /^[a-f0-9]{64}$/);

  const world = new BrowserWorldState();
  const first = world.beginObservation('active');
  const observed = world.observe('active', snapshot, Date.now(), first);
  assert.equal(observed.seq, first);
  const second = world.beginObservation('active');
  assert.equal(world.observe('active', snapshot, Date.now(), first), null);
  assert.equal(world.current('active').seq, first);
  const latest = world.observe('active', { ...snapshot, title: 'Welcome' }, Date.now(), second);
  assert.equal(latest.title, 'Welcome');
  assert.equal(world.hasRef('e2'), true);
  world.invalidate('active');
  assert.equal(world.current('active'), null);
});

test('browser actions reject refs that are absent from the current observation', async () => {
  const tools = Object.fromEntries(createBrowserTools({
    runBrowser: async () => completed({
      kind: 'snapshot',
      snapshot: { url: 'https://example.com/', title: 'Example', nodes: [{ ref: 'e1', role: 'link', name: 'More' }], totalNodes: 1, text: 'Example' }
    })
  }).map(tool => [tool.name, tool]));
  assert.equal((await tools.browser_snapshot.execute({})).status, 'ok');
  const stale = await tools.browser_act.execute({ type: 'click', ref: 'e9' });
  assert.equal(stale.status, 'stale_ref');
  assert.equal(stale.reason, 'BROWSER_REF_NOT_IN_CURRENT_OBSERVATION');
});

test('browser_find extends the current observation so offscreen refs can be used', async () => {
  let calls = 0;
  const tools = Object.fromEntries(createBrowserTools({
    runBrowser: async () => {
      calls += 1;
      if (calls === 1) {
        return completed({
          kind: 'snapshot',
          snapshot: { url: 'https://example.com/', title: 'Example', nodes: [{ ref: 'e1', role: 'link', name: 'More' }], totalNodes: 2, text: 'Example' }
        });
      }
      if (calls === 2) {
        return completed({
          kind: 'find',
          matches: [{ ref: 'e8', role: 'button', name: 'Load more', offscreen: true }],
          total: 1,
          url: 'https://example.com/'
        });
      }
      return completed({
        kind: 'act',
        target: { found: true },
        before: { url: 'https://example.com/', title: 'Example', readyState: 'complete', textDigest: 'aa', scrollY: 0, activeRef: null, target: { found: true, value: '' }, containsText: null },
        after: { url: 'https://example.com/', title: 'Example', readyState: 'complete', textDigest: 'bb', scrollY: 40, activeRef: null, target: { found: true, value: '' }, containsText: null }
      });
    }
  }).map(tool => [tool.name, tool]));
  assert.equal((await tools.browser_snapshot.execute({})).status, 'ok');
  assert.equal((await tools.browser_find.execute({ text: 'Load more' })).status, 'ok');
  const acted = await tools.browser_act.execute({ type: 'click', ref: 'e8' });
  assert.notEqual(acted.reason, 'BROWSER_REF_NOT_IN_CURRENT_OBSERVATION');
});

test('ref validation uses the full snapshot membership, not the compact 64-element view', async () => {
  const nodes = Array.from({ length: 100 }, (_, index) => ({
    ref: 'e' + (index + 1), role: 'button', name: 'Item ' + (index + 1), visible: true
  }));
  const world = new BrowserWorldState();
  const ticket = world.beginObservation('active');
  const observed = world.observe('active', {
    url: 'https://example.com/catalog', title: 'Catalog', nodes, totalNodes: 100
  }, Date.now(), ticket);
  assert.equal(observed.elements.length, 64);
  assert.equal(world.hasRef('e100'), true);
  world.extend('active', [{ ref: 'e100', role: 'button', name: 'Item 100', offscreen: true }], 'https://example.com/catalog');
  assert.equal(world.hasRef('e100'), true);

  let calls = 0;
  const tools = Object.fromEntries(createBrowserTools({
    runBrowser: async () => {
      calls += 1;
      if (calls === 1) {
        return completed({
          kind: 'snapshot',
          snapshot: { url: 'https://example.com/catalog', title: 'Catalog', nodes, totalNodes: 100, text: 'Catalog' }
        });
      }
      return completed({
        kind: 'act',
        target: { found: true },
        before: { url: 'https://example.com/catalog', title: 'Catalog', readyState: 'complete', textDigest: 'aa', scrollY: 0, activeRef: null, target: { found: true, value: '' }, containsText: null },
        after: { url: 'https://example.com/catalog', title: 'Catalog', readyState: 'complete', textDigest: 'bb', scrollY: 40, activeRef: null, target: { found: true, value: '' }, containsText: null }
      });
    }
  }).map(tool => [tool.name, tool]));
  assert.equal((await tools.browser_snapshot.execute({})).status, 'ok');
  const acted = await tools.browser_act.execute({ type: 'click', ref: 'e100' });
  assert.notEqual(acted.reason, 'BROWSER_REF_NOT_IN_CURRENT_OBSERVATION');
});
