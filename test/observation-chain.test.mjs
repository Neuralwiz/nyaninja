import test from 'node:test';
import assert from 'node:assert/strict';
import { buildObservationChain, compactObservation, observationFromReceipts } from '../src/core/observation-chain.mjs';
import { gameFeedback } from '../src/runner/game-proof-integration.mjs';

const source = 'const ready = false;\nthrow new Error("lamp");\n';
const files = [{ path: 'game.js', content: source, sha256: 'a'.repeat(64) }];

test('playtest and terminal locations bind to the current source line without a model call', () => {
  const chain = buildObservationChain({
    revision: 3,
    artifactDigest: 'b'.repeat(64),
    faults: ['Cannot read lamp @ https://preview.test/game.js @ 2', 'game.js:2:4'],
    workspaceFiles: files,
    lessons: [{ status: 'admitted', summary: 'game.js previously threw before the lamp was lit' }]
  });
  assert.equal(chain.authority, 'observation_only');
  assert.equal(chain.modelCallRequired, false);
  assert.equal(chain.next, 'inspect_bound_source');
  assert.equal(chain.faults[0].binding, 'source_bound');
  assert.equal(chain.faults[0].source.path, 'game.js');
  assert.equal(chain.faults[0].source.line, 2);
  assert.match(chain.faults[0].source.excerpt, /throw new Error/);
  assert.equal(chain.faults[0].lesson.authority, 'historical_hint_requires_reverification');
  assert.deepEqual(chain.parallelReads[0], { tool: 'workspace_read_file', path: 'game.js', line: 2 });
});

test('devtools objects, missing files and path escape stay unbound observations', () => {
  const chain = buildObservationChain({
    revision: 1,
    faults: [
      { text: 'lamp is not defined', where: 'https://preview.test/missing.js:4' },
      'boom @ https://preview.test/../secret.js @ 1'
    ],
    workspaceFiles: files
  });
  assert.equal(chain.faults[0].binding, 'source_missing');
  assert.equal(chain.faults[1].binding, 'unbound');
  assert.equal(chain.next, 'reobserve_fault');
});

test('stagnation and a no-effect action recommend recovery instead of repeating the action', () => {
  const stagnated = buildObservationChain({
    revision: 2,
    browser: { status: 'no_effect', reason: 'BROWSER_STAGNATION_LIMIT' }
  });
  assert.equal(stagnated.next, 'recover_with_fresh_snapshot');
  assert.equal(stagnated.parallelReads.some(read => read.tool === 'browser_snapshot'), true);
  const missed = observationFromReceipts([
    { kind: 'tool', name: 'browser_act', status: 'ok', output: { status: 'no_effect', reason: null } }
  ], 2);
  assert.equal(missed.next, 'choose_different_target');
  assert.equal(missed.authority, 'observation_only');
});

test('a later source write drops the bound fault and a failed terminal line rebinds', () => {
  const failed = {
    kind: 'tool', name: 'terminal_exec', status: 'ok',
    output: { success: false, exitCode: 1, workspaceRevision: 4, stderr: 'Error at game.js:2' }
  };
  const bound = observationFromReceipts([failed], 4, { workspaceFiles: files });
  assert.equal(bound.faults[0].binding, 'source_bound');
  assert.equal(observationFromReceipts([
    failed,
    { kind: 'tool', name: 'workspace_write_file', status: 'ok', output: { path: 'game.js' } }
  ], 5, { workspaceFiles: files }), null);
});

test('game feedback keeps the bound chain only for the built revision', () => {
  const chain = buildObservationChain({
    revision: 6,
    faults: ['lamp @ game.js @ 2'],
    workspaceFiles: files
  });
  const rows = [{
    kind: 'tool', name: 'project_build', status: 'ok',
    output: {
      schema: 'nyaninja/project-build-result/v1',
      status: 'commands_passed',
      workspaceRevision: 6,
      observationChain: chain
    }
  }];
  const current = gameFeedback(rows, 6, null, 'c'.repeat(64));
  assert.equal(current.observationChain.next, 'inspect_bound_source');
  assert.equal(current.observationChain.faults[0].excerpt.includes('throw new Error'), true);
  assert.equal(compactObservation(chain).modelCallRequired, false);
  assert.equal(gameFeedback(rows, 7, null, 'c'.repeat(64)), null);
});

test('snapshot observation details, prediction mismatch and a black frame reach the next Operator packet', () => {
  const snapshot = observationFromReceipts([{
    kind: 'tool', name: 'browser_snapshot', status: 'ok',
    output: {
      status: 'ok',
      observation: {
        blackFrame: false,
        pageErrorDetails: ['Cannot read lamp @ https://preview.test/game.js @ 2']
      }
    }
  }], 3, { workspaceFiles: files });
  assert.equal(snapshot.next, 'inspect_bound_source');
  assert.equal(snapshot.faults[0].binding, 'source_bound');
  assert.equal(snapshot.faults[0].file, 'game.js');
  assert.equal(snapshot.authority, 'observation_only');

  const mismatch = observationFromReceipts([{
    kind: 'tool', name: 'browser_act', status: 'ok',
    output: {
      status: 'ok',
      prediction: { status: 'mismatch', reason: 'PAGE_ERRORS', investigate: ['browser_snapshot', 'browser_devtools', 'source'] },
      observation: { blackFrame: false, pageErrorDetails: [] }
    }
  }], 3);
  assert.equal(mismatch.next, 'reobserve_fault');
  assert.equal(mismatch.prediction.status, 'mismatch');
  assert.equal(mismatch.parallelReads.some(read => read.tool === 'browser_devtools'), true);

  const black = observationFromReceipts([{
    kind: 'tool', name: 'browser_act', status: 'ok',
    output: { status: 'ok', observation: { blackFrame: true, pageErrorDetails: [] } }
  }], 3);
  assert.equal(black.next, 'review_visual_fault');
  assert.equal(black.visual.blackFrame, true);
  assert.equal(black.visual.review, 'model_review_required');
});
