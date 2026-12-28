import test from 'node:test';
import assert from 'node:assert/strict';
import {
  P0_BASELINE_PROMPTS,
  P0_MAIN_BASELINE_CLASSIFICATION,
  projectChatRoutingBaseline,
  projectP0BaselineSuite
} from '../src/runner/chat-routing-baseline.mjs';

test('P0 baseline measures all seven prompts and leaves live cost and latency unrun', () => {
  const suite = projectP0BaselineSuite();
  assert.equal(suite.length, 7);
  assert.deepEqual(suite.map(row => row.message), [...P0_BASELINE_PROMPTS]);
  for (const row of suite) {
    assert.equal(row.intent.measured, true);
    assert.equal(row.executionPath.measured, true);
    assert.equal(row.model.measured, true);
    assert.equal(row.reasoning.measured, true);
    assert.equal(row.promptChars.measured, true);
    assert.equal(row.promptTokenEstimate.measured, true);
    assert.equal(row.live.modelRounds.status, 'not_run');
    assert.equal(row.live.toolCalls.status, 'not_run');
    assert.equal(row.live.repeatedReads.status, 'not_run');
    assert.equal(row.live.cacheHits.status, 'not_run');
    assert.equal(row.live.durationMs.status, 'not_run');
    assert.equal(row.live.costUsd.status, 'not_run');
    assert.equal(row.live.costUsd.value, null);
    assert.equal(row.live.durationMs.value, null);
  }
});

test('historical main classification is retained separately from the candidate route', () => {
  assert.equal(P0_MAIN_BASELINE_CLASSIFICATION.length, 7);
  assert.equal(P0_MAIN_BASELINE_CLASSIFICATION[1].executionPath, 'none');
  assert.equal(P0_MAIN_BASELINE_CLASSIFICATION[2].executionPath, 'full');
  assert.equal(P0_MAIN_BASELINE_CLASSIFICATION[5].executionPath, 'research');
  const current = projectP0BaselineSuite();
  assert.equal(current[0].executionPath.value, 'full');
  assert.equal(current[1].intent.value, 'source_inspection');
  assert.equal(current[1].executionPath.value, 'full');
  assert.equal(current[2].executionPath.value, 'full');
  assert.equal(current[3].executionPath.value, 'full');
  assert.equal(current[4].executionPath.value, 'full');
  assert.equal(current[5].executionPath.value, 'full');
  assert.equal(current[6].intent.value, 'repair');
  assert.equal(current[6].executionPath.value, 'full');
  assert.equal(current[6].model.value, 'grok-4.7');
});

test('full-catalog size stays unavailable without a runtime registry', () => {
  const repair = projectChatRoutingBaseline({ message: 'Reparera felet i src/core/agent-loop.mjs' });
  assert.equal(repair.toolCatalogSize.measured, false);
  assert.equal(repair.toolCatalogSize.status, 'unavailable_without_runtime_registry');
  const inspect = projectChatRoutingBaseline({
    message: 'Kartlägg verktygsregistreringen i NyaNinja. Do not modify files.'
  });
  assert.equal(inspect.executionPath.value, 'source_inspect');
  assert.equal(inspect.toolCatalogSize.measured, true);
  assert.equal(inspect.toolCatalogSize.value, 5);
});
