import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { executeRepairDiagnostic, REPAIR_DIAGNOSTIC_OPERATIONS, verifyRepairDiagnosticReceipt } from '../src/repair/diagnostic-executor.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const evaluator = { id: 'pinned-evaluator', sha256: sha('evaluator'), command: ['frozen-check'] };
const files = [{ path: 'src/index.mjs', content: 'export const ok = true;\\n', sha256: sha('export const ok = true;\\n') }];
const identity = { artifactDigest: sha('artifact'), sourceCommitSha: 'a'.repeat(40), workspaceRevision: 9 };
const plan = (kind, hypothesisId = 'hypothesis') => ({
  kind, hypothesisId, falsifiable: true,
  action: 'Untrusted display text must not become an executable command.',
  expectedIfTrue: 'The condition is observed.', expectedIfFalse: 'The condition is not observed.'
});

test('registered baseline diagnostic executes only through the pinned evaluator and binds its evidence', async () => {
  let request;
  const result = await executeRepairDiagnostic({
    plan: plan('repeat_boundary_probe'),
    executor: { id: 'bubblewrap', supportsBoundedDiagnostics: true, evaluate: async input => {
      request = input;
      return {
        status: 'completed', exitCode: 0, testsPassed: true,
        evaluatorSha256: evaluator.sha256,
        sandbox: { boundaryProbe: { hostHidden: true, workspaceReadOnly: true, networkBlocked: true } }
      };
    }},
    evaluator, baselineFiles: files, baselineDigest: sha('baseline'),
    baselineWorkspacePath: '/isolated/baseline', identity
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.outcome, 'refutes_hypothesis');
  assert.equal(result.executionSource, 'pinned_baseline_evaluator');
  assert.equal(request.workspacePath, '/isolated/baseline');
  assert.equal(request.evaluator.sha256, evaluator.sha256);
  assert.equal(request.diagnostic.operationId, 'repeat_boundary_probe');
  assert.equal(Object.hasOwn(request, 'command'), false);
  assert.equal(result.identity.workspaceRevision, 9);
  assert.match(result.evidenceSha256, /^[a-f0-9]{64}$/);
  assert.equal(result.observation.source, 'trusted_repair_diagnostic');
  assert.equal(result.observation.status, 'unknown');
  assert.equal(result.observation.executionStatus, 'completed');
});

test('runtime diagnostics require a pinned deadline-enforcing adapter and exact identity echo', async () => {
  const args = {
    plan: plan('reproduce_external_failure'),
    executor: {
      diagnosticAdapter: { id: 'browser-run', sha256: sha('adapter'), enforcesDeadline: true },
      diagnose: async input => ({
        adapterId: input.adapter.id,
        adapterSha256: input.adapter.sha256,
        operationId: input.operationId,
        baselineDigest: input.baseline.digest,
        evaluatorSha256: input.evaluator.sha256,
        identity: input.identity,
        outcome: 'supports_hypothesis',
        deadlineEnforced: true, elapsedMs: 1200, summary: 'Browser failure reproduced.',
        evidence: { reproduced: true, traceDigest: sha('trace') }
      })
    },
    evaluator, baselineFiles: files, baselineDigest: sha('baseline'), identity
  };
  const result = await executeRepairDiagnostic(args);
  assert.equal(result.status, 'completed');
  assert.equal(result.outcome, 'supports_hypothesis');
  assert.equal(result.executionSource, 'pinned_runtime_diagnostic_adapter');
  assert.equal(result.observation.status, 'unknown');
  const unpinned = await executeRepairDiagnostic({
    ...args,
    executor: { diagnose: args.executor.diagnose }
  });
  assert.equal(unpinned.status, 'not_run');
  assert.equal(unpinned.reason, 'TRUSTED_RUNTIME_DIAGNOSTIC_ADAPTER_UNAVAILABLE');
});

test('runtime diagnostic receipt with mismatched revision or adapter identity is rejected', async () => {
  const result = await executeRepairDiagnostic({
    plan: plan('rebind_runtime_evidence'),
    executor: {
      diagnosticAdapter: { id: 'browser-run', sha256: sha('adapter'), enforcesDeadline: true },
      diagnose: async input => ({
        adapterId: input.adapter.id,
        adapterSha256: input.adapter.sha256,
        operationId: input.operationId,
        baselineDigest: input.baseline.digest,
        evaluatorSha256: input.evaluator.sha256,
        identity: { ...input.identity, workspaceRevision: 8 },
        outcome: 'supports_hypothesis', deadlineEnforced: true, elapsedMs: 1200,
        evidence: { rebound: true }
      })
    },
    evaluator, baselineFiles: files, baselineDigest: sha('baseline'), identity
  });
  assert.equal(result.status, 'unknown');
  assert.equal(result.reason, 'TRUSTED_RUNTIME_DIAGNOSTIC_RECEIPT_INVALID');
});

test('unknown operations, untrusted plans, and missing baseline fail closed', async () => {
  const unknown = await executeRepairDiagnostic({
    plan: plan('arbitrary_shell_command'),
    executor: { evaluate: async () => { throw new Error('must not run'); } },
    evaluator, baselineFiles: files, baselineDigest: sha('baseline')
  });
  assert.equal(unknown.status, 'not_run');
  assert.equal(unknown.reason, 'DIAGNOSTIC_PLAN_NOT_ALLOWLISTED');
  assert.equal(Object.keys(REPAIR_DIAGNOSTIC_OPERATIONS).includes('arbitrary_shell_command'), false);
  const missing = await executeRepairDiagnostic({
    plan: plan('executor_health_probe'),
    executor: { evaluate: async () => { throw new Error('must not run'); } },
    evaluator, baselineFiles: [], baselineDigest: sha('baseline')
  });
  assert.equal(missing.status, 'not_run');
  assert.equal(missing.reason, 'TRUSTED_DIAGNOSTIC_BASELINE_INVALID');
});


test('prototype names cannot escape the diagnostic operation allowlist', async () => {
  const result = await executeRepairDiagnostic({
    plan: plan('__proto__'),
    executor: { supportsBoundedDiagnostics: true, evaluate: async () => { throw new Error('must not run'); } },
    evaluator, baselineFiles: files, baselineDigest: sha('baseline')
  });
  assert.equal(result.status, 'not_run');
  assert.equal(result.reason, 'DIAGNOSTIC_PLAN_NOT_ALLOWLISTED');
});


test('the exact not-run sentinel is valid absence, not a malformed execution receipt', () => {
  assert.equal(verifyRepairDiagnosticReceipt({ status: 'not_run' }), true);
  assert.equal(verifyRepairDiagnosticReceipt({ status: 'not_run', reason: 'CANDIDATE_SELECTED' }), true);
  assert.equal(verifyRepairDiagnosticReceipt({ status: 'not_run', schema: 'nyaninja/trusted-diagnostic-execution/v1' }), true);
  assert.equal(verifyRepairDiagnosticReceipt({ status: 'not_run', reason: 'x', evidence: { passed: true } }), false);
  assert.equal(verifyRepairDiagnosticReceipt({ status: 'not_run', schema: 'wrong-schema' }), false);
});

test('persisted diagnostic receipts are independently integrity-checked without becoming green product evidence', async () => {
  const receipt = await executeRepairDiagnostic({
    plan: plan('reproduce_external_failure'),
    executor: {
      diagnosticAdapter: { id: 'browser-run', sha256: sha('adapter'), enforcesDeadline: true },
      diagnose: async input => ({
        adapterId: input.adapter.id,
        adapterSha256: input.adapter.sha256,
        operationId: input.operationId,
        baselineDigest: input.baseline.digest,
        evaluatorSha256: input.evaluator.sha256,
        identity: input.identity,
        outcome: 'supports_hypothesis',
        deadlineEnforced: true,
        elapsedMs: 1200,
        summary: 'Baseline browser failure reproduced.',
        evidence: { reproduced: true, traceDigest: sha('trace') }
      })
    },
    evaluator, baselineFiles: files, baselineDigest: sha('baseline'), identity
  });
  assert.equal(verifyRepairDiagnosticReceipt(receipt), true);
  assert.equal(receipt.observation.status, 'unknown');
  assert.equal(receipt.observation.executionStatus, 'completed');

  const tamperedEvidence = structuredClone(receipt);
  tamperedEvidence.evidence.summary = 'Changed after execution';
  assert.equal(verifyRepairDiagnosticReceipt(tamperedEvidence), false);

  const rebound = structuredClone(receipt);
  rebound.observation.workspaceRevision++;
  assert.equal(verifyRepairDiagnosticReceipt(rebound), false);

  const falseGreen = structuredClone(receipt);
  falseGreen.observation.status = 'passed';
  assert.equal(verifyRepairDiagnosticReceipt(falseGreen), false);
});


test('diagnostic experiment receipt binds hypothesis, target, evaluator, identity and evidence digest', async () => {
  const result = await executeRepairDiagnostic({
    plan: plan('repeat_boundary_probe', 'boundary_identity'),
    executor: { id: 'bubblewrap', supportsBoundedDiagnostics: true, evaluate: async () => ({
      status: 'completed', exitCode: 0, testsPassed: true,
      evaluatorSha256: evaluator.sha256,
      sandbox: { boundaryProbe: { hostHidden: true, workspaceReadOnly: true, networkBlocked: true } }
    }) },
    evaluator, baselineFiles: files, baselineDigest: sha('bound-baseline'),
    baselineWorkspacePath: '/isolated/baseline',
    identity: { ...identity, sourceDigest: sha('source'), planDigest: sha('plan') }
  });
  assert.equal(verifyRepairDiagnosticReceipt(result), true);
  assert.equal(result.experiment.schema, 'nyaninja/repair-diagnostic-experiment/v1');
  assert.equal(result.experiment.targetDigest, result.baselineDigest);
  assert.equal(result.experiment.evaluatorSha256, evaluator.sha256);
  assert.equal(verifyRepairDiagnosticReceipt({ ...result, baselineDigest: sha('other-baseline') }), false);
  assert.equal(verifyRepairDiagnosticReceipt(result, { targetDigest: sha('other-baseline') }), false);
  assert.equal(verifyRepairDiagnosticReceipt(result, { evaluatorSha256: sha('other-evaluator') }), false);
  assert.equal(verifyRepairDiagnosticReceipt(result, { identity: { ...result.identity, workspaceRevision: 8 } }), false);
});
