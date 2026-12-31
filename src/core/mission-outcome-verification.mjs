import { classifyToolOutcome } from './tool-outcome-classification.mjs';
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import {
  COMPOSITE_DELIVERY_VERIFICATION_NAME,
  digestCompositeDeliveryManifest,
  findCompositeDeliveryReceipt
} from './composite-delivery-manifest.mjs';

export const MISSION_OUTCOME_VERIFICATION_SCHEMA = 'nyaninja/mission-outcome-verification/v1';
const RESULT_DIGEST = /^[a-f0-9]{64}$/;
const EXECUTION_DONE = new Set(['completed', 'completed_with_caveat']);
const CHAIN_FAILED = new Set(['failed', 'incomplete', 'mismatch', 'broken']);

function digestOrNull(value) {
  return RESULT_DIGEST.test(value ?? '') ? value : null;
}

function clipId(value, max = 128) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
}

function clipRevision(value) {
  if (Number.isSafeInteger(value) && value >= 0) return String(value);
  return clipId(value, 64);
}

function savedPatchDigest(entries) {
  const rows = Array.isArray(entries) ? entries : [];
  for (let index = rows.length - 1; index >= 0; index--) {
    const entry = rows[index];
    if (entry?.kind === 'tool' && entry.name === 'product_source_save_patch' &&
        entry.status === 'ok' && entry.output?.status === 'saved' &&
        RESULT_DIGEST.test(entry.output?.sha256 ?? '')) {
      return entry.output.sha256;
    }
  }
  return null;
}

function boundPatchDigest(entry) {
  const candidates = [
    entry?.output?.patchSha256, entry?.input?.patchSha256,
    entry?.output?.verification?.patchSha256, entry?.output?.evaluation?.patchSha256,
    entry?.output?.patchDigest, entry?.output?.sha256
  ];
  return candidates.find(value => RESULT_DIGEST.test(value ?? '')) ?? null;
}

function independentVerification(entry) {
  if (entry?.kind === 'verification') {
    const statuses = [entry.status, entry.output?.status].filter(value => value != null);
    const status = statuses.includes('failed') ? 'failed'
      : statuses.length && statuses.every(value => value === 'passed') ? 'passed' : 'not_run';
    const resultDigest = digestOrNull(entry.output?.resultDigest);
    return {
      key: 'verification:' + (entry.id ?? entry.hash ?? status),
      kind: 'verification',
      status,
      resultDigest,
      receiptId: entry.id ?? null,
      projectId: clipId(entry.projectId, 120),
      missionId: clipId(entry.missionId),
      planDigest: digestOrNull(entry.input?.planDigest ?? entry.output?.planDigest),
      revision: clipRevision(entry.output?.commitSha ?? entry.input?.revision ?? entry.output?.revision)
    };
  }
  if (entry?.kind !== 'mission' || !['mission.task_completed', 'mission.task_reverified'].includes(entry.name)) return null;
  const taskId = typeof entry.input?.taskId === 'string' ? entry.input.taskId.trim() : '';
  const settled = entry.status == null || entry.status === 'completed' ||
    (entry.name === 'mission.task_reverified' && entry.status === 'running');
  const status = entry.output?.verification === 'failed' || entry.status === 'failed' ? 'failed'
    : entry.output?.verification === 'passed' && settled ? 'passed' : 'not_run';
  const resultDigest = digestOrNull(entry.output?.resultDigest);
  if (!taskId) return { key: 'unbound', kind: 'task', status: 'not_run', resultDigest: null, receiptId: null };
  const scope = [entry.projectId, entry.missionId, entry.input?.planDigest, taskId];
  return {
    key: 'task:' + JSON.stringify(scope),
    kind: 'task',
    taskId,
    status,
    resultDigest,
    receiptId: entry.id ?? null,
    projectId: clipId(entry.projectId, 120),
    missionId: clipId(entry.missionId),
    planDigest: digestOrNull(entry.input?.planDigest),
    revision: clipRevision(entry.output?.commitSha ?? entry.input?.revision ?? entry.output?.revision)
  };
}

function collectIndependentVerifications(entries, ancestors = new Set()) {
  const latest = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const item = independentVerification(entry);
    if (!item) continue;
    if (ancestors.size && item.kind === 'task' && item.taskId) {
      item.key = 'task:' + JSON.stringify([item.projectId, item.missionId,
        ancestors.has(item.planDigest) ? 'lineage' : item.planDigest, item.taskId]);
    }
    // A recheck by the same independent verifier of the same delivered
    // artifact supersedes its earlier verdict. Different verifiers, artifacts,
    // missions and revisions remain independent; missing required scope never
    // proves two attempts identical. A fresh unrelated pass must
    // never erase a separate failed check. Unbound verification stays unique.
    const scopedVerification = item.kind === 'verification' &&
      typeof entry?.name === 'string' && entry.name.trim() &&
      item.resultDigest && item.projectId && item.missionId &&
      item.planDigest && item.revision
      ? 'verification:' + JSON.stringify([
          entry.name, item.projectId, item.missionId, item.planDigest,
          item.revision, item.resultDigest
        ])
      : null;
    const key = item.kind === 'task' ? item.key : (scopedVerification ?? Symbol());
    if (item.kind === 'task' || scopedVerification) latest.delete(key);
    latest.set(key, item);
  }
  return [...latest.values()];
}

function taskVerificationStatus(entries, ancestors) {
  const rows = collectIndependentVerifications(entries, ancestors).filter(row => row.kind === 'task');
  if (rows.some(row => row.status === 'failed')) {
    return { status: 'failed', tasks: rows };
  }
  const passed = rows.filter(row => row.status === 'passed' && RESULT_DIGEST.test(row.resultDigest ?? ''));
  if (rows.length && passed.length === rows.length) {
    return { status: 'passed', tasks: rows };
  }
  return { status: 'not_run', tasks: rows };
}

export function latestIndependentVerification(entries, ancestors = new Set()) {
  const collected = collectIndependentVerifications(entries, ancestors instanceof Set ? ancestors : new Set());
  const patchSha256 = savedPatchDigest(entries);
  if (patchSha256) {
    const rows = Array.isArray(entries) ? entries : [];
    const latestByCheck = new Map();
    for (const entry of rows) {
      const bound = boundPatchDigest(entry);
      if (bound !== patchSha256) continue;
      if (entry?.kind === 'verification') {
        const statuses = [entry.status, entry.output?.status].filter(value => value != null);
        const status = statuses.includes('failed') ? 'failed'
          : statuses.length && statuses.every(value => value === 'passed') ? 'passed' : 'not_run';
        latestByCheck.set('verification:' + (entry.name ?? entry.id ?? 'unbound'), {
          status, receiptId: entry.id ?? null
        });
        continue;
      }
      if (entry?.kind === 'tool' && entry.name === 'laboratory_verify' && entry.status === 'ok' &&
          entry.output?.verification?.independent === true) {
        const labStatus = entry.output.verification.status;
        latestByCheck.set('tool:laboratory_verify', {
          status: ['accepted', 'passed'].includes(labStatus) ? 'passed'
            : labStatus === 'failed' ? 'failed' : 'not_run',
          receiptId: entry.id ?? null
        });
        continue;
      }
      if (entry?.kind === 'tool' && entry.name === 'mission_laboratory_verify' && entry.status === 'ok') {
        latestByCheck.set('tool:mission_laboratory_verify', {
          status: entry.output?.verification === 'passed' ? 'passed'
            : entry.output?.verification === 'failed' ? 'failed' : 'not_run',
          receiptId: entry.id ?? null
        });
      }
    }
    const checks = [...latestByCheck.values()];
    const failed = checks.find(row => row.status === 'failed');
    if (failed) {
      return { status: 'failed', resultDigest: patchSha256, receiptId: failed.receiptId, tasks: collected };
    }
    const passed = checks.filter(row => row.status === 'passed');
    if (passed.length && passed.length === checks.length) {
      return { status: 'passed', resultDigest: patchSha256, receiptId: passed.at(-1).receiptId, tasks: collected };
    }
    return { status: 'not_run', resultDigest: null, receiptId: null, tasks: collected, reason: 'PATCH_VERIFIER_RECEIPT_MISSING' };
  }
  if (collected.some(row => row.status === 'failed')) {
    return { status: 'failed', resultDigest: null, receiptId: collected.find(row => row.status === 'failed')?.receiptId ?? null, tasks: collected };
  }
  const passed = collected.filter(row => row.status === 'passed' && RESULT_DIGEST.test(row.resultDigest ?? ''));
  if (collected.length && passed.length === collected.length) {
    const digests = [...new Set(passed.map(row => row.resultDigest))];
    return {
      status: 'passed',
      resultDigest: digests.length === 1 ? digests[0] : null,
      resultDigests: digests,
      receiptId: collected.at(-1).receiptId,
      tasks: collected
    };
  }
  return { status: 'not_run', resultDigest: null, receiptId: null, tasks: collected };
}

function toolEvidence(entries) {
  const tools = (Array.isArray(entries) ? entries : []).filter(entry => entry?.kind === 'tool');
  const categories = tools.map(classifyToolOutcome);
  return {
    toolReceiptCount: tools.length,
    successfulTools: categories.filter(category => category === 'success').length,
    unknownTools: categories.filter(category => category === 'unknown' || category === 'partial').length,
    failedTools: categories.filter(category => category === 'failure').length,
    blockedTools: categories.filter(category => category === 'blocked').length,
    partialTools: categories.filter(category => category === 'partial').length
  };
}

/**
 * Find the digest of the delivered result. A verifier digest is never used as
 * a substitute for a missing delivered-result digest.
 */
function verifiedPatchDigest(receipts) {
  const patchSha256 = savedPatchDigest(receipts);
  if (!patchSha256) return null;
  const verification = latestIndependentVerification(receipts);
  return verification.status === 'passed' && verification.resultDigest === patchSha256 ? patchSha256 : null;
}

export function findDeliveredResultDigest(receipts, explicit = null) {
  const rows = Array.isArray(receipts) ? receipts : [];
  const composite = findCompositeDeliveryReceipt(rows);
  const savedPatch = savedPatchDigest(rows);
  const verifiedPatch = verifiedPatchDigest(rows);
  for (let index = rows.length - 1; index >= 0; index--) {
    const entry = rows[index];
    if (!entry || entry.kind === 'verification') continue;
    if (entry.kind === 'tool' && entry.name === 'product_source_save_patch') continue;
    const output = entry.output && typeof entry.output === 'object' ? entry.output : {};
    const candidate = digestOrNull(output.deliveryDigest) ?? digestOrNull(output.deliveredResultDigest);
    if (candidate && !(savedPatch && candidate === savedPatch && !verifiedPatch)) return candidate;
    if (entry.kind === 'mission' && entry.name === 'studio.artifact_presented' &&
        digestOrNull(output.artifactDigest ?? output.deliveryDigest)) {
      return output.artifactDigest ?? output.deliveryDigest;
    }
    if (entry.kind === 'tool' && entry.name === 'project_build' &&
        ['ok', 'passed', 'completed'].includes(entry.status) &&
        digestOrNull(output.artifactDigest) &&
        (output.status == null || ['ok', 'passed', 'completed', 'commands_passed'].includes(output.status))) {
      return output.artifactDigest;
    }
    if (entry.kind === 'tool' && entry.status === 'ok' && output.status === 'candidate_stored' &&
        digestOrNull(output.chatAsset?.sha256 ?? output.sha256)) {
      return output.chatAsset?.sha256 ?? output.sha256;
    }
    if (entry.kind === 'tool' && entry.name === 'mission_laboratory_export' &&
        entry.status === 'ok' && verifiedPatch &&
        digestOrNull(output.sha256 ?? output.patchSha256) === verifiedPatch) {
      return verifiedPatch;
    }
  }
  if (RESULT_DIGEST.test(explicit ?? '') && explicit !== composite?.digest &&
      !(savedPatch && explicit === savedPatch && !verifiedPatch)) {
    return explicit;
  }
  if (composite?.manifest?.finalArtifactDigest &&
      RESULT_DIGEST.test(composite.manifest.finalArtifactDigest) &&
      composite.manifest.finalArtifactDigest !== composite.digest) {
    return composite.manifest.finalArtifactDigest;
  }
  // A single shared task result digest can identify the delivered result.
  // Distinct task digests are not collapsed into the last verifier digest.
  const taskDigests = [...new Set(rows.flatMap(entry => {
    if (entry?.kind !== 'mission' || !['mission.task_completed', 'mission.task_reverified'].includes(entry.name)) return [];
    if (entry.output?.verification !== 'passed') return [];
    const digest = digestOrNull(entry.output?.resultDigest);
    return digest ? [digest] : [];
  }))];
  return taskDigests.length === 1 ? taskDigests[0] : null;
}

/** Earlier plan digests that the durable Mission events extended into `planDigest`. */
export function missionPlanLineage(events, planDigest) {
  const current = digestOrNull(planDigest);
  if (!current) return [];
  const parents = new Map();
  for (const event of Array.isArray(events) ? events : []) {
    if (!['mission.plan_extended', 'mission.plan_requirement_mapping_attached'].includes(event?.type)) continue;
    const next = digestOrNull(event.payload?.planDigest);
    const previous = digestOrNull(event.payload?.previousPlanDigest);
    if (next && previous) parents.set(next, previous);
  }
  const lineage = [];
  for (let digest = parents.get(current); digest && digest !== current && !lineage.includes(digest); digest = parents.get(digest)) {
    lineage.push(digest);
  }
  return lineage;
}

function scopeConflicts(rows, { projectId, missionId, planDigest, revision, ancestors = new Set() } = {}) {
  const conflicts = [];
  for (const row of rows) {
    if (projectId && row.projectId && row.projectId !== projectId) conflicts.push('project');
    if (missionId && row.missionId && row.missionId !== missionId) conflicts.push('mission');
    if (planDigest && row.planDigest && row.planDigest !== planDigest && !ancestors.has(row.planDigest)) conflicts.push('plan');
    if (revision && row.revision && row.revision !== clipRevision(revision)) conflicts.push('revision');
  }
  return [...new Set(conflicts)];
}

function missingScopeIdentities(rows, { projectId, missionId, planDigest, revision, committedDelivery } = {}) {
  if (!committedDelivery) return [];
  const missing = [];
  if (!clipId(projectId, 120)) missing.push('project');
  if (!clipId(missionId)) missing.push('mission');
  if (!digestOrNull(planDigest)) missing.push('plan');
  if (clipRevision(revision) && rows.some(row => !row.revision)) missing.push('revision');
  if (clipRevision(revision) && rows.length === 0) missing.push('revision');
  if (revision != null && revision !== '' && !clipRevision(revision)) missing.push('revision');
  for (const row of rows) {
    if (!row.projectId) missing.push('project');
    if (!row.missionId) missing.push('mission');
    if (!row.planDigest) missing.push('plan');
    if (clipRevision(revision) && !row.revision) missing.push('revision');
  }
  return [...new Set(missing)];
}

function compositeDeliveryBound({
  receipts, deliveredDigest, taskRows, requiredTaskIds, projectId, missionId, planDigest
}) {
  const composite = findCompositeDeliveryReceipt(receipts);
  if (!composite?.manifest || !composite.digest) return false;
  if (composite.entry.status === 'failed' || composite.entry.output?.status !== 'passed') return false;
  if (digestCompositeDeliveryManifest(composite.manifest) !== composite.digest) return false;
  if (!RESULT_DIGEST.test(composite.manifest.finalArtifactDigest ?? '') ||
      composite.manifest.finalArtifactDigest === composite.digest ||
      composite.manifest.finalArtifactDigest !== deliveredDigest) return false;
  if (projectId && composite.manifest.projectId !== projectId) return false;
  if (missionId && composite.manifest.missionId !== missionId) return false;
  if (planDigest && composite.manifest.planDigest !== planDigest) return false;
  const required = Array.isArray(requiredTaskIds) && requiredTaskIds.length
    ? requiredTaskIds
    : composite.manifest.requiredTaskIds;
  if (!Array.isArray(required) || required.length === 0) return false;
  if (canonicalJson(composite.manifest.requiredTaskIds) !== canonicalJson(required)) return false;
  const passedByTask = new Map(taskRows
    .filter(row => row.status === 'passed' && row.taskId)
    .map(row => [row.taskId, row]));
  return required.every(taskId => {
    const recorded = composite.manifest.tasks.find(task => task.taskId === taskId);
    const row = passedByTask.get(taskId);
    return Boolean(recorded && row && row.resultDigest === recorded.resultDigest);
  });
}

/**
 * Bind execution completion to independent verification.
 * Task verification is not whole-delivery verification. A finished model turn,
 * a successful tool call, or a verified replay hash chain is not outcome proof.
 */
export function composeMissionOutcomeVerification({
  receipts = [],
  executionStatus = null,
  goal = null,
  resultDigest = null,
  chainIntegrity = null,
  projectId = null,
  missionId = null,
  planDigest = null,
  revision = null,
  requiredTaskIds = null,
  committedDelivery = false,
  planLineage = []
} = {}) {
  const ancestors = new Set(digestOrNull(planDigest) && Array.isArray(planLineage)
    ? planLineage.filter(digest => digestOrNull(digest) && digest !== planDigest) : []);
  // A composite manifest of an ancestor plan describes an earlier, smaller plan.
  receipts = ancestors.size && Array.isArray(receipts)
    ? receipts.filter(entry => !(entry?.kind === 'verification' && entry.name === COMPOSITE_DELIVERY_VERIFICATION_NAME &&
      ancestors.has(entry.output?.manifest?.planDigest ?? entry.input?.planDigest)))
    : receipts;
  const family = ancestors.size ? new Set([...ancestors, planDigest]) : ancestors;
  const verification = latestIndependentVerification(receipts, family);
  const taskSummary = taskVerificationStatus(receipts, family);
  const savedPatch = savedPatchDigest(receipts);
  const evidence = toolEvidence(receipts);
  const deliveredDigest = findDeliveredResultDigest(receipts, resultDigest);
  const taskRows = (taskSummary.tasks ?? verification.tasks ?? []).filter(row => row.kind === 'task');
  const executionCompleted = EXECUTION_DONE.has(executionStatus);
  const chainFailed = CHAIN_FAILED.has(String(chainIntegrity ?? '').toLowerCase());
  const chainMissing = committedDelivery && String(chainIntegrity ?? '').toLowerCase() !== 'verified';
  const identityRows = committedDelivery
    ? [...taskRows, ...(verification.tasks ?? []).filter(row => row.kind === 'verification' && row.status === 'passed')]
    : taskRows;
  const conflicts = scopeConflicts(verification.tasks ?? [], {
    projectId, missionId, planDigest, revision: clipRevision(revision), ancestors
  });
  const missingScope = missingScopeIdentities(identityRows, {
    projectId, missionId, planDigest, revision,
    committedDelivery: committedDelivery && (identityRows.length > 0 || Boolean(clipRevision(revision)))
  });
  const incompleteRequiredTasks = Array.isArray(requiredTaskIds) && requiredTaskIds.length > 0 &&
    requiredTaskIds.some(taskId => !taskRows.some(row => row.taskId === taskId && row.status === 'passed'));
  const taskVerification = taskSummary.status;
  const compositeBound = compositeDeliveryBound({
    receipts, deliveredDigest, taskRows, requiredTaskIds, projectId, missionId, planDigest
  });
  const singleDigestBound = Boolean(deliveredDigest) && (
    (verification.status === 'passed' &&
      (taskRows.length
        ? taskRows.every(row => row.resultDigest === deliveredDigest)
        : verification.resultDigest === deliveredDigest)) ||
    (!savedPatch && taskVerification === 'passed' && taskRows.length > 0 &&
      taskRows.every(row => row.resultDigest === deliveredDigest))
  );
  const compositeReceipt = findCompositeDeliveryReceipt(receipts);
  const deliveryBound = committedDelivery ? compositeBound : (compositeReceipt ? compositeBound : singleDigestBound);

  let outcomeVerification = 'not_run';
  if (chainFailed || conflicts.length) outcomeVerification = chainFailed ? 'failed' : 'not_run';
  else if (verification.status === 'failed' || taskVerification === 'failed') outcomeVerification = 'failed';
  else if (chainMissing || missingScope.length || incompleteRequiredTasks) outcomeVerification = 'not_run';
  else if (deliveryBound && executionCompleted) {
    outcomeVerification = 'passed';
  }

  const goalDigest = typeof goal === 'string' && goal.trim()
    ? createHash('sha256').update(goal.trim()).digest('hex')
    : null;
  const scope = {
    projectId: clipId(projectId, 120),
    missionId: clipId(missionId),
    planDigest: digestOrNull(planDigest),
    revision: clipRevision(revision)
  };
  return Object.freeze({
    schema: MISSION_OUTCOME_VERIFICATION_SCHEMA,
    goalDigest,
    scope,
    executionStatus: typeof executionStatus === 'string' ? executionStatus : null,
    executionCompleted,
    observedReality: evidence,
    resultDigest: deliveredDigest,
    deliveredResultDigest: deliveredDigest,
    verifierResultDigest: verification.resultDigest,
    taskVerification,
    independentVerification: verification.status,
    independentReceiptId: verification.receiptId,
    outcomeVerification,
    recoveryNeeded: outcomeVerification !== 'passed' && (
      executionCompleted || evidence.unknownTools > 0 || evidence.blockedTools > 0 ||
      evidence.partialTools > 0 || verification.status === 'failed' || chainFailed
    ),
    chainIntegrity: typeof chainIntegrity === 'string' ? chainIntegrity : null,
    scopeConflicts: conflicts,
    missingScopeIdentities: missingScope,
    compositeDelivery: compositeBound,
    compositeDeliveryDigest: findCompositeDeliveryReceipt(receipts)?.digest ?? null,
    modelCompletionIsNotOutcomeVerification: true,
    replayIntegrityIsNotOutcomeVerification: true,
    taskVerificationIsNotDeliveryVerification: true,
    evidenceDigest: createHash('sha256').update(canonicalJson({
      executionStatus,
      verification: verification.status,
      deliveredDigest,
      evidence,
      goalDigest,
      scope,
      chainIntegrity: typeof chainIntegrity === 'string' ? chainIntegrity : null,
      taskVerification,
      compositeDelivery: compositeBound
    })).digest('hex')
  });
}

/**
 * Owner-facing delivery status. Mission reducer states stay unchanged.
 * Substantial engineering without passed independent verification is
 * completed_unverified, never a verified success.
 */
export function composeMissionDeliveryStatus({
  executionStatus = null,
  outcomeVerification = null,
  substantialEngineering = false,
  constructionIncomplete = false
} = {}) {
  if (executionStatus === 'cancelled') return 'cancelled';
  if (executionStatus === 'failed') return 'failed';
  if (['awaiting_approval', 'awaiting_input', 'blocked'].includes(executionStatus)) return executionStatus;
  if (constructionIncomplete === true) return 'blocked';
  if (!EXECUTION_DONE.has(executionStatus)) {
    return typeof executionStatus === 'string' ? executionStatus : null;
  }
  if (outcomeVerification === 'passed') return 'verified';
  if (outcomeVerification === 'failed') return 'verification_failed';
  if (substantialEngineering) return 'completed_unverified';
  return executionStatus;
}
