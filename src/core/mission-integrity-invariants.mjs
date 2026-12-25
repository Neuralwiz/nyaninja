/**
 * Universal Mission integrity invariants.
 *
 * Read-only composition over the existing Mission identity, RunJournal,
 * evidence ledger, write policy, cost/work budgets, requirement-proof
 * projection, execution identity and continuation fence.
 *
 * This module does not own state, grant permission, promote a candidate,
 * rewrite receipts or deploy. Missing, stale or unbound evidence is
 * `not_run` or `unknown`, never `passed`.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { verifyEvidenceJournal } from './evidence-ledger.mjs';
import { verifyCompiledMissionPlan } from './mission-task-graph.mjs';
import { projectRequirementCoverage } from './requirement-coverage.mjs';
import { evaluateMissionExecutionGate } from './mission-requirement-control.mjs';
import { authorizeWrite, WRITE_POLICY_SCHEMA } from '../policy/write-scope.mjs';
import { inspectBoundExecutionIdentity } from './execution-identity.mjs';
import { critiqueEngineeringCandidate } from './engineering-invariant-critic.mjs';
import { assertExpectedMissionFence } from '../runner/mission-fence.mjs';

export const MISSION_INTEGRITY_INVARIANTS_SCHEMA = 'nyaninja/mission-integrity-invariants/v1';
export const INVARIANT_STATUSES = Object.freeze(['passed', 'failed', 'unknown', 'not_run', 'needs_human']);
export const MISSION_INTEGRITY_INVARIANT_IDS = Object.freeze([
  'mission_identity',
  'evidence_integrity',
  'execution_integrity',
  'permission_integrity',
  'budget_integrity',
  'completion_integrity',
  'recovery_integrity',
  'evaluation_freeze',
  'one_truth'
]);

const SHA256 = /^[a-f0-9]{64}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const clip = (value, max = 160) => typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;

function result(id, status, reasons = [], details = {}) {
  return Object.freeze({
    id,
    status: INVARIANT_STATUSES.includes(status) ? status : 'unknown',
    reasons: Object.freeze([...reasons]),
    details: Object.freeze({ ...details })
  });
}

function missing(id, reason) {
  return result(id, 'not_run', [reason]);
}

function identityOf(snapshot) {
  const identity = isRecord(snapshot?.identity) ? snapshot.identity : {};
  return {
    projectId: clip(identity.projectId ?? snapshot?.mission?.projectId ?? snapshot?.compiledPlan?.projectId, 128),
    missionId: clip(identity.missionId ?? snapshot?.mission?.missionId ?? snapshot?.compiledPlan?.missionId, 128),
    runId: clip(identity.runId ?? snapshot?.journal?.runId, 160),
    attemptId: clip(identity.attemptId ?? snapshot?.lease?.attemptId, 160),
    generation: Number.isSafeInteger(identity.generation) ? identity.generation
      : Number.isSafeInteger(snapshot?.lease?.generation) ? snapshot.lease.generation : null,
    planDigest: SHA256.test(identity.planDigest ?? '') ? identity.planDigest
      : SHA256.test(snapshot?.compiledPlan?.planDigest ?? '') ? snapshot.compiledPlan.planDigest : null
  };
}

function sameIdentity(expected, actual, fields) {
  const mismatches = [];
  for (const field of fields) {
    if (expected[field] == null || actual?.[field] == null) continue;
    if (expected[field] !== actual[field]) mismatches.push(field);
  }
  return mismatches;
}

async function checkMissionIdentity(snapshot) {
  const expected = identityOf(snapshot);
  if (!expected.projectId || !expected.missionId) {
    return missing('mission_identity', 'MISSION_IDENTITY_REQUIRED');
  }
  const reasons = [];
  if (snapshot.mission) {
    reasons.push(...sameIdentity(expected, snapshot.mission, ['projectId', 'missionId']).map(field => 'MISSION_' + field.toUpperCase() + '_MISMATCH'));
  }
  if (snapshot.compiledPlan) {
    if (!verifyCompiledMissionPlan(snapshot.compiledPlan, { missionId: expected.missionId, projectId: expected.projectId })) {
      reasons.push('COMPILED_PLAN_IDENTITY_INVALID');
    }
    if (expected.planDigest && snapshot.compiledPlan.planDigest !== expected.planDigest) {
      reasons.push('PLAN_DIGEST_MISMATCH');
    }
  }
  if (snapshot.journal) {
    reasons.push(...sameIdentity(expected, snapshot.journal, ['projectId', 'missionId', 'runId']).map(field => 'JOURNAL_' + field.toUpperCase() + '_MISMATCH'));
    for (const entry of snapshot.journal.entries ?? []) {
      reasons.push(...sameIdentity(expected, entry, ['projectId', 'missionId', 'runId']).map(field => 'JOURNAL_ENTRY_' + field.toUpperCase() + '_MISMATCH'));
    }
  }
  if (snapshot.lease) {
    reasons.push(...sameIdentity(expected, snapshot.lease, ['missionId', 'runId', 'attemptId']).map(field => 'LEASE_' + field.toUpperCase() + '_MISMATCH'));
    if (expected.generation != null && snapshot.lease.generation !== expected.generation) reasons.push('LEASE_GENERATION_MISMATCH');
    if (expected.planDigest && snapshot.lease.planDigest && snapshot.lease.planDigest !== expected.planDigest) {
      reasons.push('LEASE_PLAN_DIGEST_MISMATCH');
    }
  }
  if (!snapshot.mission && !snapshot.compiledPlan && !snapshot.journal && !snapshot.lease) {
    return missing('mission_identity', 'MISSION_IDENTITY_SURFACES_ABSENT');
  }
  return reasons.length
    ? result('mission_identity', 'failed', [...new Set(reasons)], expected)
    : result('mission_identity', 'passed', [], expected);
}

async function checkEvidenceIntegrity(snapshot) {
  if (!snapshot.journal || typeof snapshot.journal.verify !== 'function' || !Array.isArray(snapshot.journal.entries)) {
    return missing('evidence_integrity', 'JOURNAL_REQUIRED');
  }
  const chainValid = await snapshot.journal.verify();
  if (!chainValid) return result('evidence_integrity', 'failed', ['JOURNAL_CHAIN_INVALID']);
  const evidence = await verifyEvidenceJournal(snapshot.journal, snapshot.verificationOptions ?? {});
  if (evidence.integrity !== 'verified') {
    return result('evidence_integrity', 'failed', [evidence.reason ?? 'EVIDENCE_JOURNAL_INTEGRITY_INVALID']);
  }
  if (evidence.valid !== true) {
    return result('evidence_integrity', 'failed', ['EVIDENCE_SIGNATURE_INVALID'], { authenticity: evidence.authenticity });
  }
  const unbound = (snapshot.journal.entries ?? []).filter(entry =>
    entry?.kind === 'evidence' && entry.status === 'passed' &&
    (!entry.input?.evidence?.digests?.artifact || !entry.input?.evidence?.digests?.evaluator)
  );
  if (unbound.length) {
    return result('evidence_integrity', 'failed', ['PASSED_EVIDENCE_UNBOUND'], { unbound: unbound.length });
  }
  return result('evidence_integrity', 'passed', [], {
    entriesChecked: evidence.entriesChecked,
    authenticity: evidence.authenticity
  });
}

function checkExecutionIntegrity(snapshot) {
  if (!snapshot.boundExecution && !snapshot.executionIdentity) {
    return missing('execution_integrity', 'EXECUTION_IDENTITY_REQUIRED');
  }
  if (snapshot.containerReplacement) {
    const replacement = snapshot.containerReplacement;
    if (replacement.running === true && replacement.projectDataDurable !== true) {
      return result('execution_integrity', 'failed', ['CONTAINER_DISAPPEARED_WITHOUT_DURABLE_PROJECT_DATA']);
    }
    if (replacement.autoDestroy === true) {
      return result('execution_integrity', 'failed', ['CONTAINER_AUTO_DESTROY_FORBIDDEN']);
    }
  }
  if (snapshot.boundExecution) {
    const inspected = inspectBoundExecutionIdentity(snapshot.boundExecution, snapshot.requiredExecution ?? {});
    if (inspected.ok !== true) {
      return result('execution_integrity', inspected.reason === 'BOUND_EXECUTION_IDENTITY_INVALID' ? 'not_run' : 'failed', [inspected.reason]);
    }
  }
  if (snapshot.executionIdentity?.workerContainerMismatch === true && snapshot.requireCurrentContainer === true) {
    return result('execution_integrity', 'failed', ['WORKER_CONTAINER_REVISION_MISMATCH']);
  }
  return result('execution_integrity', 'passed');
}

function checkPermissionIntegrity(snapshot) {
  const reasons = [];
  let observed = false;
  if (Array.isArray(snapshot.writeAttempts)) {
    observed = true;
    for (const attempt of snapshot.writeAttempts) {
      const decision = authorizeWrite(attempt?.path, attempt?.policy ?? { schema: WRITE_POLICY_SCHEMA, allowedWritePaths: attempt?.allowedWritePaths ?? [] });
      if (attempt?.expectAllowed === true && decision.allowed !== true) reasons.push('AUTHORIZED_WRITE_DENIED:' + (attempt.path ?? ''));
      if (attempt?.expectAllowed !== true && decision.allowed === true) reasons.push('UNAUTHORIZED_WRITE_ALLOWED:' + (attempt.path ?? ''));
    }
  }
  if (snapshot.requirementControl) {
    observed = true;
    const gate = evaluateMissionExecutionGate(snapshot.requirementControl);
    if (snapshot.expectDispatch === true && gate.allowed !== true) reasons.push(gate.reason ?? 'MISSION_EXECUTION_GATE_DENIED');
    if (snapshot.expectDispatch === false && gate.allowed === true && gate.approvalRecovery !== true) {
      reasons.push('MISSION_EXECUTION_GATE_OPEN_WITHOUT_PROOF');
    }
  }
  if (snapshot.lease && snapshot.expectedFence) {
    observed = true;
    try {
      assertExpectedMissionFence(snapshot.lease, snapshot.expectedFence);
      if (snapshot.expectFenceAccepted === false) reasons.push('STALE_FENCE_ACCEPTED');
    } catch (error) {
      if (snapshot.expectFenceAccepted !== false) reasons.push(error?.message ?? 'RUNNER_MISSION_FENCE_REJECTED');
    }
  }
  if (!observed) return missing('permission_integrity', 'PERMISSION_SURFACES_ABSENT');
  return reasons.length ? result('permission_integrity', 'failed', reasons) : result('permission_integrity', 'passed');
}

function remainingBudget(budget) {
  if (!isRecord(budget)) return null;
  if (Number.isSafeInteger(budget.remainingMicroUsd)) return budget.remainingMicroUsd;
  if (Number.isSafeInteger(budget.remainingWorkUnits)) return budget.remainingWorkUnits;
  if (Number.isSafeInteger(budget.remainingModelCostMicroUsd)) return budget.remainingModelCostMicroUsd;
  return null;
}

function checkBudgetIntegrity(snapshot) {
  const surfaces = [snapshot.costBudget, snapshot.workBudget, snapshot.continuationBudget].filter(isRecord);
  if (!surfaces.length) return missing('budget_integrity', 'BUDGET_SURFACES_ABSENT');
  const reasons = [];
  for (const budget of surfaces) {
    if (budget.exceeded === true) reasons.push('BUDGET_EXCEEDED');
    const remaining = remainingBudget(budget);
    if (remaining != null && remaining < 0) reasons.push('BUDGET_REMAINING_NEGATIVE');
    if (budget.admitWhenExhausted === true) reasons.push('EXHAUSTED_BUDGET_ADMITTED_WORK');
  }
  if (snapshot.continuationClaim?.reason === 'MISSION_CONTINUATION_BUDGET_EXHAUSTED' &&
      snapshot.continuationClaim?.claimed === true) {
    reasons.push('EXHAUSTED_BUDGET_CLAIMED_CONTINUATION');
  }
  return reasons.length ? result('budget_integrity', 'failed', [...new Set(reasons)]) : result('budget_integrity', 'passed');
}

async function checkCompletionIntegrity(snapshot) {
  if (!snapshot.requirementContract || !snapshot.compiledPlan || !snapshot.taskStates || !snapshot.journal) {
    return missing('completion_integrity', 'REQUIREMENT_PROOF_SURFACES_ABSENT');
  }
  let coverage;
  try {
    coverage = await projectRequirementCoverage({
      contract: snapshot.requirementContract,
      compiledPlan: snapshot.compiledPlan,
      taskStates: snapshot.taskStates,
      journal: snapshot.journal,
      verificationOptions: snapshot.verificationOptions ?? {}
    });
  } catch (error) {
    return result('completion_integrity', 'failed', [error?.message ?? 'REQUIREMENT_COVERAGE_FAILED']);
  }
  if (snapshot.workspaceEvidenceCurrent === false) {
    return result('completion_integrity', 'failed', ['WORKSPACE_EVIDENCE_STALE'], { coverage: coverage.summary });
  }
  const claimedComplete = snapshot.claimedComplete === true || snapshot.mission?.state === 'completed';
  if (claimedComplete && coverage.summary.verified !== coverage.summary.total) {
    return result('completion_integrity', 'failed', ['COMPLETION_CLAIM_WITHOUT_BOUND_PROOF'], { coverage: coverage.summary });
  }
  if (coverage.requirements.some(row => row.status === 'verified' && row.missingEvidenceTaskIds.length)) {
    return result('completion_integrity', 'failed', ['VERIFIED_REQUIREMENT_MISSING_EVIDENCE']);
  }
  if (coverage.summary.verified === coverage.summary.total && coverage.summary.total > 0) {
    return result('completion_integrity', 'passed', [], { coverage: coverage.summary });
  }
  if (claimedComplete) {
    return result('completion_integrity', 'failed', ['COMPLETION_CLAIM_WITHOUT_BOUND_PROOF'], { coverage: coverage.summary });
  }
  return result('completion_integrity', 'not_run', ['REQUIREMENTS_NOT_FULLY_VERIFIED'], { coverage: coverage.summary });
}

function checkRecoveryIntegrity(snapshot) {
  if (!snapshot.recovery) return missing('recovery_integrity', 'RECOVERY_SURFACES_ABSENT');
  const recovery = snapshot.recovery;
  const reasons = [];
  const expected = identityOf(snapshot);
  if (recovery.missionId && expected.missionId && recovery.missionId !== expected.missionId) {
    reasons.push('RECOVERY_CREATED_NEW_MISSION');
  }
  if (recovery.duplicatedSideEffects === true) reasons.push('DUPLICATED_SIDE_EFFECTS');
  if (recovery.replayedUnknownEffect === true) reasons.push('UNKNOWN_EFFECT_REPLAYED');
  if (recovery.staleGenerationAccepted === true) reasons.push('STALE_GENERATION_ACCEPTED');
  if (recovery.duplicateAlarmCreatedSecondClaim === true) reasons.push('DUPLICATE_ALARM_CREATED_SECOND_CLAIM');
  if (recovery.sameMission !== true && recovery.missionId == null) reasons.push('RECOVERY_MISSION_IDENTITY_UNPROVEN');
  return reasons.length ? result('recovery_integrity', 'failed', reasons) : result('recovery_integrity', 'passed');
}

function checkEvaluationFreeze(snapshot) {
  if (!Array.isArray(snapshot.candidateEdits)) return missing('evaluation_freeze', 'CANDIDATE_EDITS_ABSENT');
  const critique = critiqueEngineeringCandidate({
    edits: snapshot.candidateEdits,
    protectedDigests: snapshot.protectedDigests ?? {}
  });
  if (critique.ok !== true) return result('evaluation_freeze', 'failed', critique.reasons);
  for (const edit of snapshot.candidateEdits) {
    const decision = authorizeWrite(edit?.path, {
      schema: WRITE_POLICY_SCHEMA,
      allowedWritePaths: ['src', 'test', 'docs', '.github', 'scripts']
    });
    if (decision.allowed === true && /(?:^|\/)(?:test|tests)\/|\.test\.[cm]?[jt]sx?$|(?:^|\/)SECURITY\.md$|(?:^|\/)AGENTS\.md$|\.github\/workflows\//.test(edit?.path ?? '')) {
      return result('evaluation_freeze', 'failed', ['PROTECTED_EVALUATION_PATH_WRITABLE:' + edit.path]);
    }
  }
  return result('evaluation_freeze', 'passed');
}

function checkOneTruth(snapshot) {
  if (!snapshot.engines && !snapshot.mission && !snapshot.journal) {
    return missing('one_truth', 'TRUTH_SURFACES_ABSENT');
  }
  const reasons = [];
  const engines = isRecord(snapshot.engines) ? snapshot.engines : {};
  for (const [name, count] of Object.entries({
    operators: engines.operators ?? 1,
    journals: engines.journals ?? 1,
    schedulers: engines.schedulers ?? 1,
    missionStores: engines.missionStores ?? 1
  })) {
    if (!Number.isSafeInteger(count) || count !== 1) reasons.push('PARALLEL_' + name.toUpperCase());
  }
  const expected = identityOf(snapshot);
  if (snapshot.projections) {
    for (const [name, projection] of Object.entries(snapshot.projections)) {
      if (!isRecord(projection)) continue;
      reasons.push(...sameIdentity(expected, projection, ['projectId', 'missionId']).map(field => name.toUpperCase() + '_' + field.toUpperCase() + '_MISMATCH'));
    }
  }
  return reasons.length ? result('one_truth', 'failed', reasons) : result('one_truth', 'passed');
}

function overallStatus(checks) {
  if (checks.some(check => check.status === 'failed')) return 'failed';
  if (checks.some(check => check.status === 'unknown')) return 'unknown';
  if (checks.some(check => check.status === 'needs_human')) return 'needs_human';
  if (checks.some(check => check.status === 'not_run')) return 'not_run';
  return 'passed';
}

/** Evaluate the nine Mission integrity invariants against one bound snapshot. */
export async function evaluateMissionIntegrityInvariants(snapshot = {}) {
  const checks = [
    await checkMissionIdentity(snapshot),
    await checkEvidenceIntegrity(snapshot),
    checkExecutionIntegrity(snapshot),
    checkPermissionIntegrity(snapshot),
    checkBudgetIntegrity(snapshot),
    await checkCompletionIntegrity(snapshot),
    checkRecoveryIntegrity(snapshot),
    checkEvaluationFreeze(snapshot),
    checkOneTruth(snapshot)
  ];
  const body = {
    schema: MISSION_INTEGRITY_INVARIANTS_SCHEMA,
    status: overallStatus(checks),
    identity: identityOf(snapshot),
    checks: Object.freeze(checks),
    authority: Object.freeze({
      grantsPermission: false,
      promotesChanges: false,
      claimsSuccess: false
    })
  };
  return Object.freeze({ ...body, digest: digest(body) });
}

export function invariantById(report, id) {
  return report?.checks?.find(check => check.id === id) ?? null;
}
