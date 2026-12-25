import { readFile } from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
import { filterBrowserLiveViewTargets, selectBrowserHandoffTarget, resolveBrowserHandoffId } from '../src/runner/browser-handoff-target.mjs';

const first = { pageUrl: 'https://example.com/first', url: 'https://live.browser.run/first', title: 'First' };
const second = { pageUrl: 'https://skills.example/assessment?step=2', url: 'https://live.browser.run/second', title: 'Assessment' };


test('Live View candidates are restricted to the active Mission page and target', () => {
  const missionTarget = { ...second, targetId: 'target-mission' };
  const otherMissionTarget = { ...second, targetId: 'target-other-mission' };
  const candidates = filterBrowserLiveViewTargets(
    [first, missionTarget, otherMissionTarget], second.pageUrl, 'target-mission'
  );
  assert.deepEqual(candidates, [missionTarget]);
  assert.deepEqual(filterBrowserLiveViewTargets([first, second], null), []);
  assert.deepEqual(filterBrowserLiveViewTargets([first, second], 'https://other.example/'), []);
});

test('Live View URL fallback remains ambiguous when two Mission tabs share the same page URL', () => {
  const a = { ...second, targetId: undefined, url: 'https://live.browser.run/a' };
  const b = { ...second, targetId: undefined, url: 'https://live.browser.run/b' };
  const candidates = filterBrowserLiveViewTargets([a, b], second.pageUrl, 'target-mission');
  assert.equal(candidates.length, 2);
  assert.equal(selectBrowserHandoffTarget(candidates, second.pageUrl), null);
});

test('handoff selects the live view matching the active page, not array order', () => {
  assert.equal(selectBrowserHandoffTarget([first, second], 'https://skills.example/assessment?step=2#section'), second);
  assert.equal(selectBrowserHandoffTarget([second, first], 'https://example.com/first'), first);
});

test('handoff refuses to guess when multiple live tabs cannot be matched', () => {
  assert.equal(selectBrowserHandoffTarget([first, second], null), null);
  assert.equal(selectBrowserHandoffTarget([first, second], 'https://other.example/'), null);
  assert.equal(selectBrowserHandoffTarget([first], 'https://other.example/'), null, 'a single unrelated tab is not a safe fallback when an active URL is known');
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

test('handoff retries preserve the exact owner-reply correlation id', () => {
  const id = 'handoff_0123456789abcdef0123456789abcdef';
  assert.equal(resolveBrowserHandoffId({ requestedHandoffId: id, runId: 'run-1', step: 2, toolCallIndex: 9 }), id);
  assert.equal(resolveBrowserHandoffId({ requestedHandoffId: id }), id);
});

test('new handoff ids are deterministic for one tool call and distinct across calls', () => {
  const first = resolveBrowserHandoffId({ runId: 'run-1', step: 2, toolCallIndex: 9 });
  assert.match(first, /^handoff_[a-f0-9]{32}$/);
  assert.equal(resolveBrowserHandoffId({ runId: 'run-1', step: 2, toolCallIndex: 9 }), first);
  assert.notEqual(resolveBrowserHandoffId({ runId: 'run-1', step: 2, toolCallIndex: 10 }), first);
});

test('handoff ids reject malformed caller-supplied values', () => {
  assert.throws(() => resolveBrowserHandoffId({ requestedHandoffId: 'handoff_not-a-digest' }), /BROWSER_HANDOFF_ID_INVALID/);
  assert.throws(() => resolveBrowserHandoffId({ requestedHandoffId: 'https://example.com' }), /BROWSER_HANDOFF_ID_INVALID/);
});

test('portal discovery search preserves the owner-supplied service and domain constraints', async () => {
  const source = await readFile(new URL('../src/runner/chat-runtime.mjs', import.meta.url), 'utf8');
  assert.ok(source.includes('constrainPortalSearchQuery(query, body.message)'));
});

test('browser handoff refuses to open Live View without a resumable durable Mission', async () => {
  const source = await readFile(new URL('../src/runner/chat-runtime.mjs', import.meta.url), 'utf8');
  assert.match(source, /BROWSER_HANDOFF_RESUME_UNAVAILABLE/);
  assert.match(source, /BROWSER_HANDOFF_MISSION_STATE_UNAVAILABLE/);
  assert.match(source, /waiting: true, missionId/);
  assert.match(source, /cannot safely resume the same durable Mission/);
});

test('browser_handoff exposes and reuses the stable retry id in its tool contract', async () => {
  const source = await readFile(new URL('../src/runner/chat-runtime.mjs', import.meta.url), 'utf8');
  assert.ok(source.includes("handoffId: { type: 'string', pattern: '^handoff_[a-f0-9]{32}$', maxLength: 40 }"));
  assert.ok(source.includes("handoffId: requestedHandoffId"));
  assert.match(source, /status: 'still_waiting', handoffId,/);
  assert.match(source, /Match the durable owner reply\s+\/\/ before opening Live View again/,
    'a recovered handoff must not open a second waiting Live View card');
  assert.ok(source.includes('exact same handoffId'));
});
