import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserWorldState, compactBrowserWorldObservation } from '../src/adapters/browser/browser-world-state.mjs';
import { createBrowserTools } from '../src/adapters/browser/browser-tools.mjs';

const page = (nodes, url = 'https://example.com/catalog?session=private') => ({
  url, title: 'Catalog', totalNodes: nodes.length, nodes
});
const node = (ref, patch = {}) => ({
  ref, role: 'button', name: 'Continue', visible: true, enabled: true, ...patch
});

test('browser world observation strips URL secrets and never persists field values', () => {
  const snapshot = page([
    node('e1', { name: 'Contact person@example.com' }),
    node('e2', { role: 'textbox', name: 'Search', value: 'private form value' }),
    node('e3', { role: 'textbox', name: 'Password', value: 'super-secret' })
  ], 'https://owner:password@example.com/catalog?jwt=signed-secret#account');
  const result = compactBrowserWorldObservation(snapshot);
  const serialized = JSON.stringify(result);
  assert.equal(result.url, 'https://example.com/catalog');
  assert.ok(result.elements[0].name.includes('[email]'));
  const redacted = compactBrowserWorldObservation(page([node('safe', { name: 'Contact person@example.com number 123456789 token xai-1234567890abcdefghijk' })]));
  assert.ok(redacted.elements[0].name.includes('[email]'));
  assert.ok(redacted.elements[0].name.includes('[number]'));
  assert.ok(redacted.elements[0].name.includes('[token]'));
  assert.ok(!serialized.includes('private form value'));
  assert.ok(!serialized.includes('super-secret'));
  assert.ok(!serialized.includes('signed-secret'));
  assert.ok(!serialized.includes('owner:password'));
  assert.ok(!result.elements.some(item => item.ref === 'e3'), 'sensitive controls are not retained even as labels or refs');
});

test('browser world state diffs navigation, additions, removals and changed controls', () => {
  const world = new BrowserWorldState();
  const first = world.observe('active', page([node('a'), node('b')]), 1000);
  const second = world.observe('active', page([node('b', { enabled: false }), node('c')], 'https://example.com/next'), 2000);
  assert.equal(first.seq, 1);
  assert.equal(second.seq, 2);
  assert.equal(second.diff.navigated, true);
  assert.deepEqual(second.diff.added, ['c']);
  assert.deepEqual(second.diff.removed, ['a']);
  assert.deepEqual(second.diff.changed, ['b']);
});

test('late observations cannot rewind state and returned snapshots cannot mutate stored state', () => {
  const world = new BrowserWorldState();
  world.observe('main', page([node('current')]), 2000);
  assert.equal(world.observe('main', page([node('stale')]), 1500), null);
  const copy = world.current('main');
  copy.elements[0].name = 'tampered';
  assert.equal(world.current('main').elements[0].name, 'Continue');
});

test('browser world state bounds tabs and controls and deduplicates refs', () => {
  const world = new BrowserWorldState();
  const controls = Array.from({ length: 100 }, (_, i) => node('ref-' + i));
  controls.unshift(node('duplicate'), node('duplicate'));
  const observed = world.observe('tab0', page(controls), 1);
  assert.equal(observed.elements.length, 64);
  assert.equal(observed.elements.filter(item => item.ref === 'duplicate').length, 1);
  for (let i = 1; i < 12; i++) world.observe('tab' + i, page([]), i + 1);
  assert.equal(world.tabs.size, 8);
  assert.equal(world.current('tab0'), null);
});

test('browser_snapshot exposes bounded World State and journals only its compact summary', async () => {
  let call = 0;
  const tools = createBrowserTools({
    runBrowser: async () => ({
      status: 'completed',
      result: { nyaninja: { kind: 'snapshot', snapshot: page(call++ === 0 ? [node('a')] : [node('a'), node('b')]) } }
    })
  });
  const snapshotTool = tools.find(tool => tool.name === 'browser_snapshot');
  const first = await snapshotTool.execute({});
  const second = await snapshotTool.execute({});
  assert.equal(first.status, 'ok');
  assert.equal(first.worldState.seq, 1);
  assert.deepEqual(second.worldState.diff.added, ['b']);
  const receipt = snapshotTool.toReceiptOutput({ output: second });
  assert.equal(receipt.worldState.seq, 2);
  assert.ok(!JSON.stringify(receipt).includes('private'));
  assert.ok(!JSON.stringify(receipt).includes('value'));
});

test('snapshot after native-dialog tab recovery starts a fresh observation epoch', async () => {
  const tools = createBrowserTools({
    runBrowser: async () => ({
      status: 'completed',
      result: { nyaninja: {
        kind: 'snapshot',
        recoveredBlockedPage: 'https://example.com/alert.html',
        snapshot: page([node('recovered')], 'https://example.com/alert.html')
      } }
    })
  });
  const snapshotTool = tools.find(tool => tool.name === 'browser_snapshot');
  const output = await snapshotTool.execute({});
  assert.equal(output.status, 'ok');
  assert.equal(output.worldState.elements[0].ref, 'recovered');
  assert.match(output.notice, /replaced it with a fresh tab/);
  assert.equal(snapshotTool.toReceiptOutput({ output }).worldState.seq, 2);
});

test('browser action invalidates the prior observation before refs can be reused', async () => {
  let call = 0;
  const tools = createBrowserTools({
    runBrowser: async () => {
      call++;
      if (call === 1) return {
        status: 'completed',
        result: { nyaninja: { kind: 'snapshot', snapshot: page([node('go')]) } }
      };
      if (call === 2) return {
        status: 'completed',
        result: { nyaninja: {
          kind: 'act',
          before: { url: 'https://example.com/catalog', textDigest: 'before', activeRef: null, scrollY: 0 },
          after: { url: 'https://example.com/next', textDigest: 'after', activeRef: null, scrollY: 0 }
        } }
      };
      return { status: 'completed', result: { nyaninja: { kind: 'snapshot', snapshot: page([node('fresh')], 'https://example.com/next') } } };
    }
  });
  const snapshotTool = tools.find(tool => tool.name === 'browser_snapshot');
  const actTool = tools.find(tool => tool.name === 'browser_act');
  assert.equal((await snapshotTool.execute({})).status, 'ok');
  const action = await actTool.execute({ type: 'navigate', url: 'https://example.com/next' });
  assert.equal(action.status, 'ok');
  const refreshed = await snapshotTool.execute({});
  assert.equal(refreshed.status, 'ok');
  assert.equal(refreshed.worldState.diff.navigated, false, 'a post-action observation starts a fresh comparison baseline');
  assert.deepEqual(refreshed.worldState.diff.added, ['fresh']);
});

test('a late browser response cannot replace a newer in-flight observation', () => {
  const world = new BrowserWorldState();
  const olderRequest = world.beginObservation('active');
  const newerRequest = world.beginObservation('active');
  const newer = world.observe('active', page([node('newer')]), 3000, newerRequest);
  const stale = world.observe('active', page([node('older')]), 4000, olderRequest);
  assert.equal(newer.seq, newerRequest);
  assert.equal(stale, null);
  assert.equal(world.current('active').elements[0].ref, 'newer');
});

 
test('offscreen search refs extend only the current page observation', () => {
  const world = new BrowserWorldState();
  world.observe('active', page([node('visible')]), 1000);
  const extended = world.extend('active', [
    { ref: 'offscreen-1', role: 'link', name: 'Terms', offscreen: true },
    { ref: 'offscreen-1', role: 'link', name: 'Terms', offscreen: true }
  ], 'https://example.com/catalog');
  assert.ok(extended);
  assert.equal(world.hasRef('visible'), true);
  assert.equal(world.hasRef('offscreen-1'), true);
  assert.equal(extended.elements.filter(item => item.ref === 'offscreen-1').length, 1);
  assert.equal(world.extend('active', [{ ref: 'wrong-page' }], 'https://other.example/'), null);
});

test('browser actions fail closed until a current snapshot contains the requested ref', async () => {
  let calls = 0;
  const tools = createBrowserTools({
    runBrowser: async code => {
      calls++;
      if (code.includes("page('snapshot'")) return {
        status: 'completed', result: { nyaninja: { kind: 'snapshot', snapshot: page([node('fresh-ref')]) } }
      };
      return { status: 'error', error: 'SHOULD_NOT_RUN_FOR_STALE_REF' };
    }
  });
  const snapshot = tools.find(tool => tool.name === 'browser_snapshot');
  const act = tools.find(tool => tool.name === 'browser_act');
  const before = await act.execute({ type: 'click', ref: 'fresh-ref' });
  assert.equal(before.status, 'stale_ref');
  assert.equal(before.reason, 'BROWSER_SNAPSHOT_REQUIRED');
  assert.equal(calls, 0);
  await snapshot.execute({});
  const wrong = await act.execute({ type: 'click', ref: 'old-ref' });
  assert.equal(wrong.status, 'stale_ref');
  assert.equal(wrong.reason, 'BROWSER_REF_NOT_IN_LATEST_SNAPSHOT');
  assert.equal(calls, 1);
  const current = await act.execute({ type: 'click', ref: 'fresh-ref' });
  assert.equal(current.status, 'failed');
  assert.equal(calls, 2);
  assert.equal(tools.currentWorldState(), null, 'an action invalidates the observation even when execution fails');
});
