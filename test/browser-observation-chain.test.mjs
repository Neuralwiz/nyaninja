import test from 'node:test';
import assert from 'node:assert/strict';
import { assembleBrowserObservation, observationReceipt } from '../src/adapters/browser/browser-observation.mjs';
import { evaluateVisualAttention, normalizeVisualSummary } from '../src/adapters/browser/browser-visual-attention.mjs';
import { locateClickTarget, revalidateClickTarget } from '../src/adapters/browser/browser-target-fusion.mjs';
import { compareBrowserPrediction, forecastBrowserAction } from '../src/adapters/browser/browser-prediction.mjs';
import { recallVerifiedBrowserStrategy, verifiedBrowserStrategyRecord } from '../src/adapters/browser/browser-strategy-recall.mjs';
import { verifyBrowserAct } from '../src/adapters/browser/web-agent-policy.mjs';
import { createBrowserTools } from '../src/adapters/browser/browser-tools.mjs';
import { observationFromReceipts } from '../src/core/observation-chain.mjs';

const SHOT = 'A'.repeat(400);
const completed = nyaninja => ({ status: 'completed', result: { type: 'browser_screenshot', mediaType: 'image/jpeg', data: SHOT, nyaninja } });

const grid = fill => Array.from({ length: 576 }, () => fill);
const visual = (fill, extra = {}) => ({ ok: true, width: 240, height: 240, gridSize: 24, grid: grid(fill), meanLuminance: fill / 255, luminanceStdDev: 0.1, ...extra });

test('unified observation labels missing modalities as not_run and never stores screenshot bytes', () => {
  const observation = assembleBrowserObservation({
    snapshot: {
      url: 'https://example.test/app', title: 'App', readyState: 'complete',
      nodes: [{ ref: 'e1', role: 'button', name: 'Start Game', box: [10, 10, 80, 24] }],
      diagnostics: { consoleErrors: [], pageErrors: [{ text: 'lamp is not defined', where: 'game.js:2' }], failedRequests: [] }
    },
    screenshot: { mediaType: 'image/jpeg', data: 'abc123' },
    visual: visual(90),
    observedAt: 1_700_000_000_000
  });
  assert.equal(observation.schema, 'nyaninja/browser-observation/v1');
  assert.equal(observation.modalities.screenshot, 'observed');
  assert.equal(observation.modalities.pixels, 'observed');
  assert.equal(observation.modalities.console, 'observed');
  const receipt = observationReceipt(observation);
  assert.equal(JSON.stringify(receipt).includes('abc123'), false);
  assert.equal(receipt.screenshotDigest.length, 64);
  assert.equal(receipt.pageErrors, 1);
  assert.match(receipt.pageErrorDetails[0], /lamp is not defined/);
  assert.match(receipt.pageErrorDetails[0], /game\.js:2/);
  const missing = assembleBrowserObservation({ snapshot: { url: 'https://example.test/', title: 'X', nodes: [] } });
  assert.equal(missing.modalities.screenshot, 'not_run');
  assert.equal(missing.modalities.pixels, 'not_run');
  const later = assembleBrowserObservation({
    snapshot: {
      url: 'https://example.test/app', title: 'App', readyState: 'complete',
      nodes: [{ ref: 'e1', role: 'button', name: 'Start Game', box: [10, 10, 80, 24] }],
      diagnostics: { consoleErrors: [], pageErrors: [{ text: 'lamp is not defined', where: 'game.js:2' }], failedRequests: [] }
    },
    screenshot: { mediaType: 'image/jpeg', data: 'abc123' },
    visual: visual(90),
    observedAt: 1_700_000_000_999
  });
  assert.equal(later.digest, observation.digest, 'identical page evidence keeps the same digest across timestamps');
});

test('attention reuses a cached grid and escalates black frames or prediction mismatch', () => {
  const first = evaluateVisualAttention({ current: visual(80) });
  assert.equal(first.level, 'reflex');
  const same = evaluateVisualAttention({ previous: visual(80), current: visual(80) });
  assert.equal(same.reuseCached, true);
  const changed = visual(80);
  changed.grid = grid(80);
  changed.grid[0] = 200;
  const region = evaluateVisualAttention({ previous: visual(80), current: changed });
  assert.equal(region.reason, 'CHANGED_REGION');
  assert.ok(region.changedRegion);
  const black = evaluateVisualAttention({ previous: visual(80), current: visual(4, { blackFrame: true, luminanceStdDev: 0.01, meanLuminance: 0.02 }) });
  assert.equal(black.level, 'reason');
  assert.equal(black.reason, 'BLACK_FRAME');
});

test('click targets fuse name and box, then fail closed if the live target moved or vanished', () => {
  const observation = {
    elements: [
      { ref: 'e2', role: 'button', name: 'Start Game', box: [40, 50, 100, 30], visible: true, enabled: true, covered: false },
      { ref: 'e3', role: 'canvas', name: '', box: [0, 0, 200, 120], visible: true, enabled: true, covered: false }
    ],
    visual: normalizeVisualSummary(visual(70))
  };
  const located = locateClickTarget(observation, { name: 'Start Game', role: 'button' });
  assert.equal(located.status, 'ok');
  assert.equal(located.confidence, 'fused');
  assert.equal(located.target.ref, 'e2');
  const moved = revalidateClickTarget(located.target, { elements: [{ ...observation.elements[0], box: [140, 50, 100, 30] }] });
  assert.equal(moved.status, 'stale');
  assert.equal(moved.reason, 'TARGET_MOVED');
  const gone = revalidateClickTarget(located.target, { elements: [] });
  assert.equal(gone.reason, 'TARGET_GONE');
  const refreshed = revalidateClickTarget({ ...located.target, x: 190, y: 65 }, { elements: [{ ...observation.elements[0], x: 190, y: 65 }] });
  assert.equal(refreshed.status, 'ok');
  const canvas = locateClickTarget(observation, { role: 'canvas', allowCanvas: true });
  assert.equal(canvas.reason, 'CANVAS_COORDINATE_FALLBACK');
});

test('prediction mismatch on a black screen requests DevTools and source inspection', () => {
  const observation = assembleBrowserObservation({
    snapshot: { url: 'https://example.test/menu', title: 'Menu', readyState: 'complete', nodes: [{ ref: 'e2', role: 'button', name: 'Start Game', box: [1, 1, 10, 10] }] },
    visual: visual(80)
  });
  const forecast = forecastBrowserAction({ type: 'click', ref: 'e2' }, observation);
  assert.equal(forecast.expect.surface, 'application_or_game');
  const after = assembleBrowserObservation({
    snapshot: { url: 'https://example.test/play', title: 'Play', readyState: 'complete', nodes: [], diagnostics: { pageErrors: ['BOOT_ASSET_MISSING @ boot.js:5'], consoleErrors: [], failedRequests: [] } },
    visual: visual(3, { blackFrame: true, meanLuminance: 0.01, luminanceStdDev: 0.01 })
  });
  const comparison = compareBrowserPrediction(forecast, after, { status: 'unexpected' });
  assert.equal(comparison.status, 'mismatch');
  assert.ok(comparison.investigate.includes('browser_devtools'));
  assert.ok(comparison.investigate.includes('source'));
});

test('a click that lands on a black frame is unexpected, not success', () => {
  const verdict = verifyBrowserAct({
    action: { type: 'click', ref: 'e2' },
    evidence: {
      kind: 'act', target: { found: true },
      before: { url: 'https://example.test/menu', textDigest: 'a' },
      after: { url: 'https://example.test/play', textDigest: 'b' },
      pixels: { ok: true, blackFrame: true }
    }
  });
  assert.equal(verdict.status, 'unexpected');
  assert.equal(verdict.reason, 'VISUAL_BLACK_SCREEN');
});

test('browser_act refuses a click when the live target moved after the last observation', async () => {
  let calls = 0;
  const tools = Object.fromEntries(createBrowserTools({
    runBrowser: async () => {
      calls += 1;
      if (calls === 1) {
        return completed({
          kind: 'snapshot',
          snapshot: {
            url: 'https://example.test/menu', title: 'Menu', readyState: 'complete',
            nodes: [{ ref: 'e2', role: 'button', name: 'Start Game', box: [40, 50, 100, 30] }],
            totalNodes: 1, text: 'Menu'
          }
        });
      }
      return completed({
        kind: 'target',
        target: { found: true, role: 'button', name: 'Start Game', x: 240, y: 65, visible: true }
      });
    }
  }).map(tool => [tool.name, tool]));
  assert.equal((await tools.browser_snapshot.execute({})).status, 'ok');
  const moved = await tools.browser_act.execute({ type: 'click', ref: 'e2' });
  assert.equal(moved.status, 'stale_ref');
  assert.equal(moved.reason, 'TARGET_MOVED');
});

test('browser_act does not reuse click targets from a previous page after navigation', async () => {
  let calls = 0;
  const tools = Object.fromEntries(createBrowserTools({
    runBrowser: async () => {
      calls += 1;
      if (calls === 1) {
        return completed({
          kind: 'snapshot',
          snapshot: {
            url: 'https://example.test/menu', title: 'Menu', readyState: 'complete',
            nodes: [{ ref: 'e2', role: 'button', name: 'Start Game', box: [40, 50, 100, 30] }],
            totalNodes: 1, text: 'Menu'
          }
        });
      }
      if (calls === 2) {
        return completed({
          kind: 'target',
          target: { found: true, role: 'button', name: 'Start Game', x: 90, y: 65, visible: true }
        });
      }
      if (calls === 3) {
        return completed({
          kind: 'act',
          target: { found: true, role: 'button', name: 'Start Game', x: 90, y: 65 },
          before: { url: 'https://example.test/menu', title: 'Menu', readyState: 'complete', textDigest: 'a', scrollY: 0 },
          after: { url: 'https://example.test/play', title: 'Play', readyState: 'complete', textDigest: 'b', scrollY: 0 }
        });
      }
      return completed({
        kind: 'act',
        target: { found: true },
        before: { url: 'https://example.test/play', title: 'Play', readyState: 'complete', textDigest: 'b', scrollY: 0 },
        after: { url: 'https://example.test/play', title: 'Play', readyState: 'complete', textDigest: 'c', scrollY: 0 }
      });
    }
  }).map(tool => [tool.name, tool]));
  assert.equal((await tools.browser_snapshot.execute({})).status, 'ok');
  assert.equal((await tools.browser_act.execute({ type: 'click', ref: 'e2' })).status, 'ok');
  const next = await tools.browser_act.execute({ type: 'click', ref: 'e2' });
  assert.notEqual(next.reason, 'TARGET_IDENTITY_CHANGED');
  assert.notEqual(next.reason, 'TARGET_MOVED');
});

test('browser_act keeps the post-action observation so page errors can bind on the next Operator step', async () => {
  let calls = 0;
  const tools = Object.fromEntries(createBrowserTools({
    runBrowser: async () => {
      calls += 1;
      if (calls === 1) {
        return completed({
          kind: 'snapshot',
          snapshot: {
            url: 'https://example.test/menu', title: 'Menu', readyState: 'complete',
            nodes: [{ ref: 'e2', role: 'button', name: 'Start Game', box: [40, 50, 100, 30] }],
            totalNodes: 1, text: 'Menu'
          }
        });
      }
      if (calls === 2) {
        return completed({
          kind: 'target',
          target: { found: true, role: 'button', name: 'Start Game', x: 90, y: 65, visible: true }
        });
      }
      return completed({
        kind: 'act',
        target: { found: true, role: 'button', name: 'Start Game', x: 90, y: 65 },
        before: { url: 'https://example.test/menu', title: 'Menu', readyState: 'complete', textDigest: 'a', scrollY: 0 },
        after: {
          url: 'https://example.test/play', title: 'Play', readyState: 'complete', textDigest: 'b', scrollY: 0,
          diagnostics: { consoleErrors: [], pageErrors: ['Cannot read lamp @ game.js:2'], failedRequests: [] }
        },
        pixels: visual(80)
      });
    }
  }).map(tool => [tool.name, tool]));
  assert.equal((await tools.browser_snapshot.execute({})).status, 'ok');
  const acted = await tools.browser_act.execute({ type: 'click', ref: 'e2' });
  assert.equal(acted.status, 'ok');
  assert.equal(acted.observation.schema, 'nyaninja/browser-observation/v1');
  assert.equal(acted.observation.pageErrors, 1);
  assert.match(acted.observation.pageErrorDetails[0], /game\.js:2/);
  const packet = observationFromReceipts([{
    kind: 'tool', name: 'browser_act', status: 'ok', output: acted
  }], 4, { workspaceFiles: [{ path: 'game.js', content: 'const ready = false;\nthrow new Error("lamp");\n', sha256: 'a'.repeat(64) }] });
  assert.equal(packet.next, 'inspect_bound_source');
  assert.equal(packet.faults[0].binding, 'source_bound');
  assert.equal(packet.authority, 'observation_only');
});

test('only journaled verified strategies with evidence digests can be recalled', () => {
  const evidenceDigest = 'a'.repeat(64);
  const strategy = verifiedBrowserStrategyRecord({ signature: 'arcade-start-black-screen', steps: ['inspect boot.js'], evidenceDigest });
  const recalled = recallVerifiedBrowserStrategy([
    { id: 'r1', kind: 'browser_strategy', name: 'browser.strategy_verified', input: { strategy } }
  ], { signature: 'arcade-start-black-screen' });
  assert.equal(recalled.status, 'ok');
  assert.equal(recallVerifiedBrowserStrategy([{ kind: 'note', input: { strategy } }], { signature: 'arcade-start-black-screen' }).status, 'not_run');
});

for (const delayed of ['journal', 'find', 'recovered find']) {
  test('late ' + delayed + ' cannot republish evidence over a newer same-URL snapshot', async () => {
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const url = 'https://example.test/menu';
    let pages = 0;
    let finding = false;
    const tools = Object.fromEntries(createBrowserTools({
      getJournalEntries: async () => {
        if (delayed === 'journal' && pages === 1) {
          started.resolve();
          await release.promise;
        }
        return [];
      },
      runBrowser: async () => {
        if (finding) {
          finding = false;
          started.resolve();
          await release.promise;
          return completed({ url, recoveredBlockedPage: delayed === 'recovered find' ? url : null, matches: [{ ref: 'e7', role: 'button', name: 'Old' }], total: 1 });
        }
        pages++;
        return completed({ kind: 'snapshot', snapshot: {
          url, title: 'Menu', readyState: 'complete', text: 'page ' + pages,
          nodes: [{ ref: 'e' + pages, role: 'button', name: 'Play' }], totalNodes: 1
        } });
      }
    }).map(tool => [tool.name, tool]));
    const observe = () => tools.browser_snapshot.execute({});
    if (delayed.endsWith('find')) {
      assert.equal((await observe()).status, 'ok');
      finding = true;
    }
    const pending = finding ? tools.browser_find.execute({ text: 'Old' }) : observe();
    await started.promise;
    const current = await observe();
    release.resolve();
    const stale = await pending;
    assert.equal(current.status, 'ok');
    assert.equal(stale.status, 'failed');
    assert.equal(stale.reason, 'BROWSER_OBSERVATION_SUPERSEDED');
    assert.ok(!stale.screenshot && !stale.snapshot && !stale.matches?.length);
  });
}
