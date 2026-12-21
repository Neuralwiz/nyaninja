import test from 'node:test';
import assert from 'node:assert/strict';
import { decideClosedLoopAction, formatClosedLoopInstruction } from '../src/core/closed-loop-decision.mjs';

test('an unknown mutation is reconciled and never retried or learned from', () => {
  const decision = decideClosedLoopAction({
    toolName: 'external_write',
    failedStatus: 'unknown',
    diagnosis: { category: 'outcome_unknown', action: 'reconcile_operation', safeToRetry: false },
    adaptive: { selected: { toolName: 'workspace_write_file' }, learningStatus: 'exact_scope_lessons_loaded' }
  });
  assert.equal(decision.execute.nextAction, 'reconcile');
  assert.equal(decision.execute.retryAllowed, false);
  assert.equal(decision.execute.equivalentMutationAllowed, false);
  assert.equal(decision.learn.status, 'not_eligible');
  assert.equal(decision.verify.status, 'not_run');
  assert.equal(decision.authority.claimsSuccess, false);
  assert.match(formatClosedLoopInstruction(decision), /unknown/);
});

test('a failed read may select a registered alternative without granting permission', () => {
  const decision = decideClosedLoopAction({
    toolName: 'browser_read',
    failedStatus: 'failed',
    diagnosis: { category: 'transient_failure', action: 'retry_later', safeToRetry: true },
    adaptive: { selected: { toolName: 'web_read' }, reason: null, learningStatus: 'exact_scope_lookup_empty' }
  });
  assert.equal(decision.execute.nextAction, 'try_alternative');
  assert.equal(decision.plan.selectedTool, 'web_read');
  assert.equal(decision.plan.permissionGranted, false);
  assert.equal(decision.experiment.status, 'not_run');
});

test('holdout support and a passed verifier still do not promote or claim success', () => {
  const decision = decideClosedLoopAction({
    toolName: 'workspace_read_file',
    failedStatus: 'failed',
    diagnosis: { category: 'unclassified_failure', safeToRetry: false },
    adaptive: { selected: null, learningStatus: 'exact_scope_lessons_loaded' },
    receipts: [
      { id: 'twin-1', name: 'mission.twin_evaluated', status: 'completed', output: { status: 'candidate_supported_on_holdout' } },
      { id: 'ver-1', kind: 'verification', status: 'passed' }
    ]
  });
  assert.equal(decision.experiment.status, 'candidate_supported_on_holdout');
  assert.equal(decision.experiment.eligible, false);
  assert.equal(decision.verify.status, 'passed');
  assert.equal(decision.learn.status, 'eligible_after_verification');
  assert.equal(decision.authority.promotesChanges, false);
  assert.equal(decision.authority.claimsSuccess, false);
});
