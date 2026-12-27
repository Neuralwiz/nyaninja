import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyEngineeringCheck, composeObservationWorkingSet } from '../src/core/investigation-target.mjs';
import { composeCausalHypothesisSet } from '../src/core/causal-hypothesis.mjs';
import { composeMissionIntelligence } from '../src/core/closed-loop-decision.mjs';

const write = { id: 'write', kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'src/a.mjs' }, output: { path: 'src/a.mjs' } };
const ls = { id: 'ls', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'ls', cwd: '/workspace' }, output: { exitCode: 0, stdout: 'src' } };
const npmTest = {
  id: 'check', kind: 'tool', name: 'terminal_exec', status: 'ok',
  input: { command: 'npm test', cwd: '/workspace' },
  output: { exitCode: 0, checkInputsDigest: 'a'.repeat(64) }
};

test('a successful terminal observation is not a passed engineering check', () => {
  assert.equal(classifyEngineeringCheck(ls), null);
  assert.equal(classifyEngineeringCheck(npmTest), 'passed');
  assert.equal(classifyEngineeringCheck({
    ...npmTest,
    input: { command: 'node --test test/engineering-check-classification.test.mjs', cwd: '/opt/nyaninja-source' }
  }), 'passed');
  assert.equal(classifyEngineeringCheck({
    ...npmTest, output: { exitCode: 1, checkInputsDigest: 'a'.repeat(64) }
  }), 'failed');
});

test('a self-declared checkInputsDigest cannot turn ls into a passed check', () => {
  const forged = { ...ls, output: { exitCode: 0, stdout: 'src', checkInputsDigest: 'a'.repeat(64) } };
  assert.equal(classifyEngineeringCheck(forged), null);
  const unbound = { ...npmTest, output: { exitCode: 0 } };
  assert.equal(classifyEngineeringCheck(unbound), 'not_run');
  const missing = composeObservationWorkingSet({ receipts: [write, forged] });
  assert.ok(missing.knowledgeGaps.includes('check_missing_after_write'));
  assert.equal(composeMissionIntelligence({ receipts: [write, unbound] }).execute.nextAction, 'verify');
});

test('ls after a write does not clear the post-write check gap', () => {
  const missing = composeObservationWorkingSet({ receipts: [write, ls] });
  assert.ok(missing.knowledgeGaps.includes('check_missing_after_write'));
  assert.equal(composeMissionIntelligence({ receipts: [write, ls] }).execute.nextAction, 'verify');
  const checked = composeObservationWorkingSet({ receipts: [write, npmTest] });
  assert.ok(!checked.knowledgeGaps.includes('check_missing_after_write'));
});

test('historical check receipts do not verify the current revision after a new write', () => {
  const historical = { ...npmTest, historical: true, priorRunId: 'old' };
  const state = composeObservationWorkingSet({ receipts: [historical, write] });
  assert.ok(state.knowledgeGaps.includes('check_missing_after_write'));
  assert.ok(!composeCausalHypothesisSet({ receipts: [historical, write] }).hypotheses.some(item =>
    item.id === 'last_change_fixes_failure' && ['supported', 'confirmed'].includes(item.status)));
});

test('a failed ls is not treated as a failed check or failure-frame source', () => {
  const failedLs = { ...ls, output: { exitCode: 1, stderr: 'at broken (src/a.mjs:9:1)' } };
  const state = composeObservationWorkingSet({ receipts: [failedLs] });
  assert.ok(!state.knowledgeGaps.includes('check_failed'));
  assert.deepEqual(state.failureFrames, []);
});
