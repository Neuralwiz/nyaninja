import test from 'node:test';
import assert from 'node:assert/strict';
import { selectBrowserHandoffTarget } from '../src/runner/browser-handoff-target.mjs';

const first = { pageUrl: 'https://example.com/first', url: 'https://live.browser.run/first', title: 'First' };
const second = { pageUrl: 'https://skills.example/assessment?step=2', url: 'https://live.browser.run/second', title: 'Assessment' };

test('handoff selects the live view matching the active page, not array order', () => {
  assert.equal(selectBrowserHandoffTarget([first, second], 'https://skills.example/assessment?step=2#section'), second);
  assert.equal(selectBrowserHandoffTarget([second, first], 'https://example.com/first'), first);
});

test('handoff refuses to guess when multiple live tabs cannot be matched', () => {
  assert.equal(selectBrowserHandoffTarget([first, second], null), null);
  assert.equal(selectBrowserHandoffTarget([first, second], 'https://other.example/'), null);
});

test('handoff may use the only valid live tab when no active URL is available', () => {
  assert.equal(selectBrowserHandoffTarget([first], null), first);
  assert.equal(selectBrowserHandoffTarget([null, { pageUrl: 'file:///secret', url: 'https://live.browser.run/x' }, first], null), first);
});

test('handoff rejects malformed or non-Live-View targets', () => {
  assert.equal(selectBrowserHandoffTarget([{ pageUrl: 'https://example.com', url: 'https://evil.example/token' }], 'https://example.com'), null);
  assert.equal(selectBrowserHandoffTarget([], 'https://example.com'), null);
});


test('handoff initializes and snapshots Browser Run before reading Live View targets', async () => {
  const order = [];
  const result = await (await import('../src/runner/browser-handoff-target.mjs')).resolveBrowserHandoff({
    snapshot: async () => { order.push('snapshot'); return { status: 'ok', snapshot: { url: second.pageUrl } }; },
    liveView: async () => { order.push('live-view'); return { targets: [first, second] }; }
  });
  assert.deepEqual(order, ['snapshot', 'live-view']);
  assert.equal(result.target, second);
});

test('handoff can use a single live tab when snapshot observation is unavailable', async () => {
  const result = await (await import('../src/runner/browser-handoff-target.mjs')).resolveBrowserHandoff({
    snapshot: async () => ({ status: 'failed' }),
    liveView: async () => ({ targets: [first] })
  });
  assert.equal(result.target, first);
});
