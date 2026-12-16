import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdaptiveStrategyEngine } from '../src/core/adaptive-strategy-engine.mjs';

test('adaptive strategy fingerprints canonical arguments without exposing their values', () => {
  const engine = createAdaptiveStrategyEngine();
  const first = engine.fingerprint({ toolName: 'workspace_search', arguments: { query: 'secret project path', limit: 5 } });
  const reordered = engine.fingerprint({ toolName: 'workspace_search', arguments: { limit: 5, query: 'secret project path' } });
  assert.equal(first, reordered);
  assert.equal(first.length, 64);
  assert.equal(JSON.stringify(engine.describe({ availableTools: [] })).includes('secret project path'), false);
});

test('one failed identical action is remembered and a repeat is deterministically blocked', () => {
  const engine = createAdaptiveStrategyEngine();
  const action = { toolName: 'game_inspect_project', arguments: { projectId: 'project-1' } };
  assert.equal(engine.inspectAction(action).allowed, true);
  const remembered = engine.recordOutcome({ ...action, status: 'failed', reason: 'PROJECT_SCAN_FAILED', receiptId: 'receipt-1' });
  assert.equal(remembered.remembered, true);
  const decision = engine.inspectAction(action);
  assert.equal(decision.allowed, false);
  assert.equal(decision.reason, 'ADAPTIVE_IDENTICAL_ACTION_SUPPRESSED');
  assert.equal(decision.previousReceiptId, 'receipt-1');
  assert.match(decision.instruction, /different layer/);
});

test('unknown actions require reconciliation rather than blind replay', () => {
  const engine = createAdaptiveStrategyEngine();
  const action = { toolName: 'external_publish', arguments: { artifact: 'sha256:abc' } };
  engine.recordOutcome({ ...action, status: 'unknown', reason: 'TOOL_TIMEOUT_UNKNOWN', receiptId: 'receipt-unknown' });
  const decision = engine.inspectAction(action);
  assert.equal(decision.allowed, false);
  assert.match(decision.instruction, /Reconcile its operation/);
});

test('strategy context is built from live tools and remaining budget', () => {
  const engine = createAdaptiveStrategyEngine();
  const context = engine.describe({
    availableTools: [{ name: 'workspace_search', description: 'Search current source files.', risk: 'read', capabilities: ['workspace.read'], effects: ['workspace.read'] }],
    remainingRunMs: 25000,
    maxRunMs: 100000
  });
  assert.equal(context.schema, 'nyaninja/adaptive-strategy-context/v1');
  assert.equal(context.availableTools[0].name, 'workspace_search');
  assert.equal(context.remainingBudgetFraction, 0.25);
  assert.ok(context.rules.some(rule => rule.includes('exact action')));
});

test('configuration and action identity are bounded and validated', () => {
  assert.throws(() => createAdaptiveStrategyEngine({ maxRememberedFailures: 0 }), /ADAPTIVE_STRATEGY_CONFIGURATION_INVALID/);
  const engine = createAdaptiveStrategyEngine();
  assert.throws(() => engine.fingerprint({ toolName: 'Bad Tool', arguments: {} }), /ADAPTIVE_ACTION_IDENTITY_INVALID/);
});

test('a changed workspace revision creates a new strategy action identity', () => {
  const engine = createAdaptiveStrategyEngine();
  const action = { toolName: 'workspace_edit_file', arguments: { path: 'src/game.js' }, workspaceRevision: 4 };
  engine.recordOutcome({ ...action, status: 'failed', reason: 'WRITE_CONFLICT', receiptId: 'receipt-rev-4' });
  assert.equal(engine.inspectAction(action).allowed, false);
  assert.equal(engine.inspectAction({ ...action, workspaceRevision: 5 }).allowed, true);
});
