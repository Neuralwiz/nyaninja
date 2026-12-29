import test from 'node:test';
import assert from 'node:assert/strict';
import { decideClosedLoopAction, formatClosedLoopInstruction, composeMissionIntelligence, formatMissionIntelligence } from '../src/core/closed-loop-decision.mjs';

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

test('independent mission verification is read from the journal and a later failure overrides a pass', () => {
  const digest = 'a'.repeat(64);
  const passed = decideClosedLoopAction({
    toolName: 'workspace_write_file',
    failedStatus: 'failed',
    diagnosis: { category: 'unclassified_failure', safeToRetry: false },
    adaptive: { selected: null, learningStatus: 'exact_scope_lessons_loaded' },
    receipts: [
      { id: 'tool-1', kind: 'tool', name: 'workspace_write_file', status: 'ok' },
      { id: 'task-1', kind: 'mission', name: 'mission.task_completed', status: 'completed', input: { taskId: 'repair' }, output: { verification: 'passed', resultDigest: digest } }
    ]
  });
  assert.equal(passed.verify.status, 'passed');
  assert.equal(passed.verify.receiptId, 'task-1');
  assert.equal(passed.learn.status, 'eligible_after_verification');

  const failed = decideClosedLoopAction({
    toolName: 'workspace_write_file',
    failedStatus: 'failed',
    diagnosis: { category: 'unclassified_failure', safeToRetry: false },
    adaptive: { selected: null, learningStatus: 'exact_scope_lessons_loaded' },
    receipts: [
      { id: 'task-1', kind: 'mission', name: 'mission.task_completed', status: 'completed', input: { taskId: 'repair' }, output: { verification: 'passed', resultDigest: digest } },
      { id: 'task-2', kind: 'mission', name: 'mission.task_reverified', status: 'running', input: { taskId: 'repair' }, output: { verification: 'failed', resultDigest: digest } }
    ]
  });
  assert.equal(failed.verify.status, 'failed');
  assert.equal(failed.learn.status, 'not_eligible');

  const toolOnly = decideClosedLoopAction({
    toolName: 'workspace_write_file',
    failedStatus: 'failed',
    diagnosis: { category: 'unclassified_failure', safeToRetry: false },
    receipts: [{ id: 'tool-1', kind: 'tool', name: 'workspace_write_file', status: 'ok' }]
  });
  assert.equal(toolOnly.verify.status, 'not_run');
});

test('mission intelligence stays fail-closed and keeps an open plan from looking finished', () => {
  const snapshot = composeMissionIntelligence({
    receipts: [{ id: 'tool-1', kind: 'tool', name: 'workspace_write_file', status: 'ok' }],
    openPlanSteps: [{ id: 2, title: 'Run tests', status: 'pending' }],
    workspaceRevision: 4
  });
  assert.equal(snapshot.schema, 'nyaninja/mission-intelligence/v1');
  assert.equal(snapshot.execute.nextAction, 'verify');
  assert.equal(snapshot.verify.status, 'not_run');
  assert.equal(snapshot.authority.claimsSuccess, false);
  assert.equal(snapshot.authority.authorizesTools, false);
  assert.match(formatMissionIntelligence(snapshot), /Open plan: 2\. Run tests/);
});

test('an unknown write forces reconcile and a stalled run asks for a strategy change', () => {
  const unknown = composeMissionIntelligence({
    receipts: [{ id: 'tool-2', kind: 'tool', name: 'workspace_write_file', status: 'unknown', output: { effectRisk: 'write' } }]
  });
  assert.equal(unknown.execute.nextAction, 'reconcile');
  assert.equal(unknown.execute.retryAllowed, false);

  const stalled = composeMissionIntelligence({
    receipts: [{ id: 'tool-3', kind: 'tool', name: 'terminal_exec', status: 'failed' }],
    stalledSteps: 3,
    engineering: { next: 'diagnose' }
  });
  assert.equal(stalled.execute.nextAction, 'diagnose');
});

test('a repeated tool failure changes strategy instead of repeating the same diagnosis', () => {
  const once = composeMissionIntelligence({
    receipts: [{ id: 'tool-4', kind: 'tool', name: 'terminal_exec', status: 'failed' }]
  });
  assert.equal(once.execute.nextAction, 'diagnose');
  const repeated = composeMissionIntelligence({
    receipts: [
      { id: 'tool-4', kind: 'tool', name: 'terminal_exec', status: 'failed' },
      { id: 'tool-5', kind: 'tool', name: 'terminal_exec', status: 'failed' }
    ]
  });
  assert.equal(repeated.execute.nextAction, 'change_strategy');
  assert.equal(repeated.authority.claimsSuccess, false);
  const afterPatch = composeMissionIntelligence({
    receipts: [
      { id: 'tool-6', kind: 'tool', name: 'run_tests', status: 'ok', output: { exitCode: 1, status: 'failed' } },
      { id: 'tool-7', kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'src/decoy.mjs' }, output: { path: 'src/decoy.mjs' } },
      { id: 'tool-8', kind: 'tool', name: 'run_tests', status: 'ok', output: { exitCode: 1, status: 'failed' } }
    ]
  });
  assert.equal(afterPatch.execute.nextAction, 'diagnose');
});


test('a prior intelligence pulse remains an unanswered observation need', () => {
  const snapshot = composeMissionIntelligence({
    receipts: [],
    priorReceipts: [{
      id: 'old:r9', priorRunId: 'old', historical: true, kind: 'cognition', name: 'intelligence.pulse',
      status: 'completed', output: { nextQuestionId: 'q-clearance', nextQuestion: 'Why did clearance fail?', status: 'completed' }
    }],
    workspaceRevision: 2
  });
  assert.equal(snapshot.observe.priorPulseNextQuestionId, 'q-clearance');
  assert.equal(snapshot.observe.priorPulseNextQuestion, 'Why did clearance fail?');
  assert.match(formatMissionIntelligence(snapshot), /q-clearance unanswered: Why did clearance fail\?/);
});

test('a prior-run unknown write still forces reconcile and never authorizes a retry', () => {
  const priorReceipts = [{
    id: 'old:r4', priorRunId: 'old', historical: true, kind: 'tool', name: 'workspace_write_file',
    status: 'unknown', hash: 'c'.repeat(64), contractDigest: 'd'.repeat(64),
    input: { path: 'src/a.mjs' },
    output: { effectRisk: 'write', idempotencyKey: 'op-1', effectState: 'reconciliation_required' }
  }];
  const snapshot = composeMissionIntelligence({ receipts: [], priorReceipts, workspaceRevision: 2 });
  assert.equal(snapshot.execute.nextAction, 'reconcile');
  assert.equal(snapshot.execute.retryAllowed, false);
  assert.equal(snapshot.execute.equivalentMutationAllowed, false);
  assert.equal(snapshot.understand.unknownWrite, true);
  assert.equal(snapshot.verify.status, 'not_run');
  assert.match(formatMissionIntelligence(snapshot), /unknown write is still open/);

  const reconciled = composeMissionIntelligence({
    receipts: [],
    priorReceipts: [
      ...priorReceipts,
      {
        id: 'old:r5', priorRunId: 'old', historical: true, kind: 'tool', name: 'workspace_write_file',
        status: 'duplicate', hash: 'e'.repeat(64), contractDigest: 'd'.repeat(64),
        input: { path: 'src/a.mjs' },
        output: { effectRisk: 'write', idempotencyKey: 'op-1', priorStatus: 'completed', reconciled: true }
      }
    ],
    workspaceRevision: 2
  });
  assert.equal(reconciled.understand.unknownWrite, false);
  assert.notEqual(reconciled.execute.nextAction, 'reconcile');
});

test('an active experiment selection changes the intelligence snapshot without becoming verification', () => {
  const snapshot = composeMissionIntelligence({
    receipts: [{
      id: 'r8', kind: 'tool', name: 'mission_active_experiment_select', status: 'ok',
      output: { selection: { selectedExperimentId: 'probe-a', status: 'selected' } }
    }]
  });
  assert.equal(snapshot.experiment.status, 'selected_not_executed');
  assert.equal(snapshot.experiment.selectedExperimentId, 'probe-a');
  assert.equal(snapshot.experiment.eligible, false);
  assert.equal(snapshot.verify.status, 'not_run');
  assert.equal(snapshot.execute.nextAction, 'observe');
  assert.match(formatMissionIntelligence(snapshot), /selected_not_executed \(probe-a\)/);
  assert.match(formatMissionIntelligence(snapshot), /has not been executed/);
});

test('historical independent verification stays historical and cannot pass the current revision', () => {
  const snapshot = composeMissionIntelligence({
    receipts: [],
    priorReceipts: [{
      id: 'old:r9', priorRunId: 'old', historical: true, kind: 'mission',
      name: 'mission.task_completed', status: 'completed',
      input: { taskId: 'repair' },
      output: { verification: 'passed', resultDigest: 'a'.repeat(64) }
    }]
  });
  assert.equal(snapshot.verify.status, 'not_run');
  assert.equal(snapshot.learn.priorVerificationCount, 1);
  assert.equal(snapshot.learn.priorVerification[0].status, 'passed');
  assert.equal(snapshot.authority.claimsSuccess, false);
  assert.match(formatMissionIntelligence(snapshot), /Historical verification cannot prove the current revision/);
});

test('historical observations are revision-bound and do not replace current verification', () => {
  const priorReceipts = [{ id: 'old:r1', priorRunId: 'old', historical: true, kind: 'tool', name: 'workspace_read_file', status: 'ok', input: { path: 'src/cause.mjs' }, output: { path: 'src/cause.mjs', content: 'broken', sha256: 'a'.repeat(64), workspaceRevision: 2 } }];
  const current = composeMissionIntelligence({ priorReceipts, workspaceRevision: 2 });
  assert.ok(current.observations.retained.some(item => item.path === 'src/cause.mjs'));
  const stale = composeMissionIntelligence({ priorReceipts, workspaceRevision: 3 });
  assert.equal(stale.observations.retained.some(item => item.path === 'src/cause.mjs'), false);
  assert.equal(current.verify.status, 'not_run');
  assert.deepEqual(current.verify, composeMissionIntelligence({ workspaceRevision: 2 }).verify);
});

test('current verification cannot be inherited from an earlier workspace revision', () => {
  const receipt = { id: 'revision-check', kind: 'verification', status: 'passed', workspaceRevision: 2 };
  assert.equal(composeMissionIntelligence({ receipts: [receipt], workspaceRevision: 2 }).verify.status, 'passed');
  assert.equal(composeMissionIntelligence({ receipts: [receipt], workspaceRevision: 3 }).verify.status, 'not_run');
  assert.equal(composeMissionIntelligence({ receipts: [{ ...receipt, workspaceRevision: null }], workspaceRevision: 3 }).verify.status, 'not_run');
  assert.equal(composeMissionIntelligence({ receipts: [receipt, { ...receipt, id: 'fresh-check', workspaceRevision: 3 }], workspaceRevision: 3 }).verify.status, 'passed');
});

test('same-revision verification cannot certify another repository or explicitly different commit', () => {
  const receipt = { id: 'commit-check', kind: 'verification', status: 'passed', workspaceRevision: 3,
    repository: 'owner/source', commitSha: 'a'.repeat(40) };
  const ctx = { receipts: [receipt], workspaceRevision: 3, repository: 'owner/source', sourceCommitSha: 'a'.repeat(40) };
  assert.equal(composeMissionIntelligence(ctx).verify.status, 'passed');
  assert.equal(composeMissionIntelligence({ ...ctx, sourceCommitSha: 'b'.repeat(40) }).verify.status, 'not_run');
  assert.equal(composeMissionIntelligence({ ...ctx, repository: 'owner/other' }).verify.status, 'not_run');
});

test('a later current task reverification replaces its stale result and cache tracks changed verdicts', () => {
  const stale = { id: 'task-old', kind: 'mission', name: 'mission.task_completed', status: 'completed',
    input: { taskId: 'repair' }, output: { verification: 'passed', resultDigest: 'a'.repeat(64), workspaceRevision: 1 } };
  const current = { ...stale, id: 'task-new', name: 'mission.task_reverified',
    output: { ...stale.output, workspaceRevision: 2, resultDigest: 'b'.repeat(64) } };
  const ctx = { workspaceRevision: 2, receipts: [stale, current] };
  assert.equal(composeMissionIntelligence(ctx).verify.status, 'passed');
  assert.equal(composeMissionIntelligence({ ...ctx, receipts: [stale, { ...current, output: { ...current.output, verification: 'failed' } }] }).verify.status, 'failed');
});

test('contradictory independent verification never turns failure into a pass', () => {
  const snapshot = composeMissionIntelligence({ workspaceRevision: 4, receipts: [
    { id: 'contradictory-verdict', kind: 'verification', status: 'failed', output: { status: 'passed', workspaceRevision: 4 } }
  ] });
  assert.equal(snapshot.verify.status, 'failed');
});
