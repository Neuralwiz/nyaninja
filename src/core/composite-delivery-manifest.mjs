/**
 * Independently verified composite delivery for multi-task Missions.
 * Task verification is not whole-delivery verification. Distinct intermediate
 * task results bind through this manifest; they are never collapsed into one
 * task digest.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { verifyCompiledMissionPlan } from './mission-task-graph.mjs';
import { boundTaskArtifactDigest } from './requirement-coverage.mjs';

export const COMPOSITE_DELIVERY_MANIFEST_SCHEMA = 'nyaninja/composite-delivery-manifest/v1';
export const COMPOSITE_DELIVERY_EVALUATOR = 'nyaninja/composite-delivery-evaluator/v1';
export const COMPOSITE_DELIVERY_VERIFICATION_NAME = 'independent.composite_delivery';

const DIGEST = /^[a-f0-9]{64}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digestOf = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const clipId = (value, max = 128) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
const clipRevision = value =>
  Number.isSafeInteger(value) && value >= 0 ? String(value) : clipId(value, 64);

function sortedIds(values) {
  return [...new Set((Array.isArray(values) ? values : [])
    .filter(value => typeof value === 'string' && value.trim())
    .map(value => value.trim()))].sort();
}

function taskDependsOn(task) {
  return sortedIds(task?.dependsOn);
}

export function digestCompositeDeliveryManifest(manifest) {
  if (!isRecord(manifest)) return null;
  const { digest: _ignored, ...body } = manifest;
  return digestOf({ ...body, schema: COMPOSITE_DELIVERY_MANIFEST_SCHEMA });
}

const RUNNABLE_EVIDENCE_KINDS = new Set(['build', 'runtime', 'browser']);
const DELIVERY_TOOL_NAMES = new Set([
  'project_build', 'github_writeback_publish', 'github_writeback_verify',
  'mission_laboratory_export'
]);
const SYNTHESIZED_VERIFIERS = new Set(['workspace_snapshot_reread']);
const PHYSICAL_ARTIFACT_TOOLS = new Set([
  'product_source_save_patch', 'mission_laboratory_export', 'mission_laboratory_verify',
  'laboratory_verify', 'project_build', 'workspace_read_file', 'workspace_write_file',
  'workspace_apply_edits', 'workspace_edit_file'
]);

function outputRecord(entry) {
  return entry?.output && typeof entry.output === 'object' ? entry.output : {};
}

function firstDigest(values) {
  return values.find(value => DIGEST.test(value ?? '')) ?? null;
}

export function journalPhysicalArtifactDigest(journalEntries) {
  const entries = Array.isArray(journalEntries) ? journalEntries : [];
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    const output = outputRecord(entry);
    const candidate = firstDigest([
      output.deliveryDigest, output.deliveredResultDigest, output.patchSha256,
      output.verification?.patchSha256, output.artifactDigest, output.sha256,
      output.chatAsset?.sha256
    ]);
    if (!candidate) continue;
    if (entry?.name === 'mission.artifact_delivered' || SYNTHESIZED_VERIFIERS.has(output.verifier)) continue;
    if (entry?.kind === 'tool' && PHYSICAL_ARTIFACT_TOOLS.has(entry.name) &&
        ['ok', 'passed', 'completed'].includes(entry.status)) {
      return candidate;
    }
    if (entry?.kind === 'tool' && (DIGEST.test(output.deliveryDigest ?? '') || DIGEST.test(output.deliveredResultDigest ?? ''))) {
      return output.deliveryDigest ?? output.deliveredResultDigest;
    }
  }
  return null;
}

/** Physical product identity is a bound artifact digest, never a hash of sub-results. */
export function physicalFinalArtifactDigest(tasks) {
  const rows = Array.isArray(tasks) ? tasks : [];
  if (rows.length === 0) return null;
  const artifacts = rows.map(task => DIGEST.test(task?.artifactDigest ?? '') ? task.artifactDigest : null);
  if (artifacts.some(value => !value)) return null;
  return artifacts.every(value => value === artifacts[0]) ? artifacts[0] : null;
}

function entryArtifactDigests(entry) {
  const output = outputRecord(entry);
  const evidence = entry?.input?.evidence && typeof entry.input.evidence === 'object' ? entry.input.evidence : {};
  return [
    output.artifactDigest, output.sha256, output.patchSha256, output.verification?.patchSha256,
    output.verification?.artifactDigest, output.deliveryDigest, output.deliveredResultDigest,
    output.finalArtifactDigest, evidence.digests?.artifact, entry?.input?.artifactDigest, entry?.input?.patchSha256
  ].filter(value => DIGEST.test(value ?? ''));
}

function summarizeSubtaskStages(compiledPlan, taskStates) {
  const tasks = Array.isArray(compiledPlan?.tasks) ? compiledPlan.tasks : [];
  const executed = tasks.length > 0 && tasks.every(task => taskStates?.[task.id]?.status === 'completed');
  const verified = executed && tasks.every(task =>
    taskStates?.[task.id]?.verification?.status === 'passed' && DIGEST.test(taskStates[task.id]?.resultDigest ?? ''));
  return {
    executed: executed ? 'passed' : 'not_run',
    subtasks: verified ? 'passed' : 'not_run',
    integration: 'not_run',
    runnable: 'not_run',
    independentVerification: 'not_run',
    delivery: 'not_run'
  };
}

const RUNNABLE_TOOL_NAMES = new Set([
  'project_build', 'mission_laboratory_export'
]);
const INDEPENDENT_VERIFIER_TOOLS = new Set([
  'laboratory_verify', 'mission_laboratory_verify',
  'mission_verify_workspace_read', 'mission_verify_workspace_write',
  'mission_verify_workspace_list', 'mission_verify_workspace_edit'
]);

function journalHasRunnableArtifact(journalEntries, artifactDigest) {
  const entries = Array.isArray(journalEntries) ? journalEntries : [];
  return entries.some(entry => {
    if (!entryArtifactDigests(entry).includes(artifactDigest)) return false;
    if (entry?.output?.synthesizedFromTaskState === true) return false;
    if (entry?.kind === 'evidence') {
      const evidence = entry.input?.evidence;
      if (evidence?.subject?.id === 'workspace-snapshot') return false;
      if (evidence?.synthesizedFromTaskState === true) return false;
      return evidence?.status === 'passed' && RUNNABLE_EVIDENCE_KINDS.has(evidence.kind);
    }
    if (entry?.kind === 'tool' && RUNNABLE_TOOL_NAMES.has(entry.name) &&
        ['ok', 'passed', 'completed'].includes(entry.status) &&
        (entry.output?.status == null ||
          ['ok', 'passed', 'completed', 'commands_passed', 'saved', 'exported'].includes(entry.output.status))) {
      return true;
    }
    return false;
  });
}

function entryRevision(entry) {
  const output = outputRecord(entry);
  const evidence = entry?.input?.evidence && typeof entry.input.evidence === 'object' ? entry.input.evidence : {};
  return clipRevision(
    output.commitSha ?? output.revision ?? output.verification?.commitSha ??
    entry?.input?.revision ?? entry?.input?.commitSha ?? evidence.revision
  );
}

function taskRevision(state) {
  return clipRevision(
    state?.result?.commitSha ?? state?.revision ?? state?.result?.revision ?? state?.result?.workspaceRevision
  );
}

export function resolveCompositeDeliveryRevision({
  revision = null,
  revisionApplicability = 'required',
  taskStates = null,
  compiledPlan = null
} = {}) {
  if (revisionApplicability === 'not_applicable') {
    return { status: 'ok', applicability: 'not_applicable', revision: null };
  }
  if (revision === '') {
    return {
      status: 'needs_reverification',
      applicability: 'required',
      revision: null,
      reason: 'COMPOSITE_DELIVERY_REVISION_CONFLICT'
    };
  }
  const taskIds = Array.isArray(compiledPlan?.tasks) ? compiledPlan.tasks.map(task => task.id) : Object.keys(taskStates ?? {});
  const revisions = taskIds.map(taskId => taskRevision(taskStates?.[taskId]));
  const present = revisions.filter(Boolean);
  const unique = [...new Set(present)];
  if (unique.length > 1) {
    return {
      status: 'needs_reverification',
      applicability: 'required',
      revision: null,
      reason: 'COMPOSITE_DELIVERY_REVISION_CONFLICT'
    };
  }
  const requested = clipRevision(revision);
  if (revision != null && revision !== '' && !requested) {
    return {
      status: 'not_run',
      applicability: 'required',
      revision: null,
      reason: 'COMPOSITE_DELIVERY_REVISION_IDENTITY_MISSING'
    };
  }
  if (requested && unique.length === 1 && requested !== unique[0]) {
    return {
      status: 'needs_reverification',
      applicability: 'required',
      revision: null,
      reason: 'COMPOSITE_DELIVERY_REVISION_CONFLICT'
    };
  }
  if (revisions.length > 0 && present.length !== revisions.length) {
    return {
      status: 'not_run',
      applicability: 'required',
      revision: null,
      reason: 'COMPOSITE_DELIVERY_REVISION_IDENTITY_MISSING'
    };
  }
  const resolved = requested ?? unique[0] ?? null;
  if (!resolved) {
    return {
      status: 'not_run',
      applicability: 'required',
      revision: null,
      reason: 'COMPOSITE_DELIVERY_REVISION_IDENTITY_MISSING'
    };
  }
  return { status: 'ok', applicability: 'required', revision: resolved };
}

function journalHasIndependentArtifactVerification(journalEntries, artifactDigest, revision = null) {
  const entries = Array.isArray(journalEntries) ? journalEntries : [];
  const requiredRevision = clipRevision(revision);
  return entries.some(entry => {
    if (!entryArtifactDigests(entry).includes(artifactDigest)) return false;
    if (requiredRevision && entryRevision(entry) !== requiredRevision) return false;
    if (entry?.output?.synthesizedFromTaskState === true) return false;
    if (entry?.kind === 'verification' && entry.name === 'independent.artifact') {
      if (SYNTHESIZED_VERIFIERS.has(entry.output?.verifier)) return false;
      const statuses = [entry.status, entry.output?.status].filter(value => value != null);
      return statuses.length > 0 && statuses.every(value => value === 'passed');
    }
    if (entry?.kind === 'tool' && INDEPENDENT_VERIFIER_TOOLS.has(entry.name) &&
        ['ok', 'passed', 'completed'].includes(entry.status)) {
      if (entry.name === 'mission_laboratory_verify') return entry.output?.verification === 'passed';
      if (entry.name === 'laboratory_verify') {
        return entry.output?.verification?.independent === true &&
          ['accepted', 'passed'].includes(entry.output.verification.status);
      }
      return entry.output?.status === 'passed';
    }
    return false;
  });
}

function journalHasDeliveredArtifact(journalEntries, artifactDigest, revision = null) {
  const entries = Array.isArray(journalEntries) ? journalEntries : [];
  const requiredRevision = clipRevision(revision);
  return entries.some(entry => {
    if (entry?.kind === 'verification' && entry.name === COMPOSITE_DELIVERY_VERIFICATION_NAME) return false;
    if (entry?.kind === 'tool' && entry.name === 'product_source_save_patch') return false;
    const output = outputRecord(entry);
    const delivered = firstDigest([
      output.deliveryDigest, output.deliveredResultDigest, output.artifactDigest, output.sha256,
      output.patchSha256, output.chatAsset?.sha256, output.delivery?.artifactDigest
    ]);
    if (delivered !== artifactDigest) return false;
    if (requiredRevision && entryRevision(entry) !== requiredRevision) return false;
    if (entry?.name === 'mission.artifact_delivered') return false;
    if (entry?.output?.synthesizedFromTaskState === true || entry?.output?.inferredByChat === true) return false;
    if (entry?.kind === 'mission' && entry.name === 'studio.artifact_presented' &&
        ['completed', 'ok', 'presented'].includes(entry.status ?? output.status) &&
        ['presented', 'delivered'].includes(output.status) &&
        output.launch === true) {
      return true;
    }
    if (entry?.kind === 'tool' && ['mission_laboratory_export', 'github_writeback_publish', 'github_writeback_verify'].includes(entry.name) &&
        ['ok', 'passed', 'completed'].includes(entry.status)) return true;
    if (entry?.kind === 'tool' && entry.status === 'ok' && output.status === 'candidate_stored') return true;
    if (output.delivery?.schema === 'nyaninja/mission-delivery-evidence/v1' &&
        ['passed', 'verified'].includes(output.deliveryStatus ?? output.delivery?.status ?? output.status)) {
      return true;
    }
    return false;
  });
}

export function studioArtifactPresentationReceipt({
  artifactDigest, revision, projectId = null, missionId = null, planDigest = null
} = {}) {
  if (!DIGEST.test(artifactDigest ?? '') || !clipRevision(revision)) return null;
  return {
    kind: 'mission',
    name: 'studio.artifact_presented',
    status: 'completed',
    ...(projectId ? { projectId } : {}),
    ...(missionId ? { missionId } : {}),
    input: {
      artifactDigest,
      revision: clipRevision(revision),
      ...(planDigest ? { planDigest } : {})
    },
    output: {
      status: 'presented',
      artifactDigest,
      deliveryDigest: artifactDigest,
      revision: clipRevision(revision),
      launch: true
    }
  };
}

export function composeCompositeDeliveryManifest({
  compiledPlan,
  taskStates,
  requirementContract = null,
  finalArtifactDigest = null
} = {}) {
  if (!verifyCompiledMissionPlan(compiledPlan)) {
    return { ok: false, reason: 'COMPOSITE_DELIVERY_PLAN_INVALID' };
  }
  if (!isRecord(taskStates)) {
    return { ok: false, reason: 'COMPOSITE_DELIVERY_TASK_STATES_MISSING' };
  }
  const requiredTaskIds = compiledPlan.tasks.map(task => task.id);
  const tasks = [];
  for (const task of compiledPlan.tasks) {
    const state = taskStates[task.id];
    if (state?.status !== 'completed' || state.verification?.status !== 'passed' ||
        !DIGEST.test(state.resultDigest ?? '')) {
      return { ok: false, reason: 'COMPOSITE_DELIVERY_REQUIRED_TASK_INCOMPLETE', taskId: task.id };
    }
    const artifactDigest = boundTaskArtifactDigest(state.result);
    const evaluatorDigest = DIGEST.test(state.verification?.evaluatorDigest ?? '')
      ? state.verification.evaluatorDigest : null;
    tasks.push({
      taskId: task.id,
      resultDigest: state.resultDigest,
      artifactDigest: DIGEST.test(artifactDigest ?? '') ? artifactDigest : null,
      evaluatorDigest,
      dependsOn: taskDependsOn(task)
    });
  }
  const requirementDigest = DIGEST.test(requirementContract?.digest ?? '')
    ? requirementContract.digest : null;
  const sourceDigest = DIGEST.test(requirementContract?.sourceDigest ?? '')
    ? requirementContract.sourceDigest : null;
  const body = {
    schema: COMPOSITE_DELIVERY_MANIFEST_SCHEMA,
    projectId: compiledPlan.projectId,
    missionId: compiledPlan.missionId,
    planDigest: compiledPlan.planDigest,
    requirementDigest,
    sourceDigest,
    requiredTaskIds,
    tasks,
    finalArtifactDigest: DIGEST.test(finalArtifactDigest ?? '')
      ? finalArtifactDigest
      : physicalFinalArtifactDigest(tasks),
    integrationEvaluator: COMPOSITE_DELIVERY_EVALUATOR
  };
  return { ok: true, manifest: Object.freeze({ ...body, digest: digestOf(body) }) };
}

function requirementEvidencePresent(journalEntries, {
  projectId, missionId, planDigest, requirementContract, task, state
}) {
  if (!requirementContract) return true;
  const requirementIds = Array.isArray(task.requirementIds) ? task.requirementIds : [];
  if (requirementIds.length === 0) return true;
  const artifactDigest = boundTaskArtifactDigest(state?.result);
  const evaluatorDigest = state?.verification?.evaluatorDigest;
  if (!DIGEST.test(artifactDigest ?? '') || !DIGEST.test(evaluatorDigest ?? '')) return false;
  const entries = Array.isArray(journalEntries) ? journalEntries : [];
  return requirementIds.every(requirementId => entries.some(entry => {
    const evidence = entry?.input?.evidence;
    if (entry?.kind !== 'evidence' || !isRecord(evidence) || evidence.status !== 'passed') return false;
    if (evidence.projectId !== projectId || evidence.missionId !== missionId) return false;
    if (evidence.subject?.type !== 'requirement' || evidence.subject?.id !== requirementId) return false;
    if (evidence.digests?.source !== requirementContract.sourceDigest) return false;
    if (evidence.digests?.artifact !== artifactDigest || evidence.digests?.evaluator !== evaluatorDigest) return false;
    const refs = Array.isArray(evidence.references) ? evidence.references : [];
    return refs.some(ref => ref.kind === 'mission_plan' && ref.id === planDigest && ref.digest === planDigest) &&
      refs.some(ref => ref.kind === 'mission_task' && ref.id === task.id && ref.digest === state.resultDigest);
  }));
}

export function evaluateCompositeDeliveryManifest(manifest, {
  compiledPlan,
  taskStates,
  requirementContract = null,
  journalEntries = [],
  projectId = null,
  missionId = null,
  planDigest = null,
  revision = null,
  revisionApplicability = 'required',
  currentSnapshotDigest = null
} = {}) {
  if (!isRecord(manifest) || manifest.schema !== COMPOSITE_DELIVERY_MANIFEST_SCHEMA) {
    return { status: 'not_run', reason: 'COMPOSITE_DELIVERY_MANIFEST_MISSING' };
  }
  const expectedDigest = digestCompositeDeliveryManifest(manifest);
  if (!DIGEST.test(manifest.digest ?? '') || manifest.digest !== expectedDigest) {
    return { status: 'failed', reason: 'COMPOSITE_DELIVERY_MANIFEST_DIGEST_MISMATCH' };
  }
  if (!verifyCompiledMissionPlan(compiledPlan)) {
    return { status: 'not_run', reason: 'COMPOSITE_DELIVERY_PLAN_INVALID' };
  }
  if (projectId && manifest.projectId !== projectId) {
    return { status: 'failed', reason: 'COMPOSITE_DELIVERY_PROJECT_MISMATCH' };
  }
  if (missionId && manifest.missionId !== missionId) {
    return { status: 'failed', reason: 'COMPOSITE_DELIVERY_MISSION_MISMATCH' };
  }
  if (planDigest && manifest.planDigest !== planDigest) {
    return { status: 'failed', reason: 'COMPOSITE_DELIVERY_PLAN_MISMATCH' };
  }
  if (manifest.projectId !== compiledPlan.projectId || manifest.missionId !== compiledPlan.missionId ||
      manifest.planDigest !== compiledPlan.planDigest) {
    return { status: 'failed', reason: 'COMPOSITE_DELIVERY_PLAN_IDENTITY_MISMATCH' };
  }
  if (requirementContract) {
    if (!DIGEST.test(requirementContract.digest ?? '') || manifest.requirementDigest !== requirementContract.digest) {
      return { status: 'not_run', reason: 'COMPOSITE_DELIVERY_REQUIREMENT_DIGEST_MISSING' };
    }
    if (DIGEST.test(requirementContract.sourceDigest ?? '') &&
        manifest.sourceDigest !== requirementContract.sourceDigest) {
      return { status: 'failed', reason: 'COMPOSITE_DELIVERY_SOURCE_DIGEST_MISMATCH' };
    }
  }
  const requiredTaskIds = compiledPlan.tasks.map(task => task.id);
  if (canonicalJson(manifest.requiredTaskIds) !== canonicalJson(requiredTaskIds)) {
    return { status: 'not_run', reason: 'COMPOSITE_DELIVERY_REQUIRED_TASK_SET_MISMATCH' };
  }
  if (!Array.isArray(manifest.tasks) || manifest.tasks.length !== requiredTaskIds.length) {
    return { status: 'not_run', reason: 'COMPOSITE_DELIVERY_REQUIRED_TASK_SET_INCOMPLETE' };
  }
  if (!isRecord(taskStates)) {
    return { status: 'not_run', reason: 'COMPOSITE_DELIVERY_TASK_STATES_MISSING' };
  }
  const stages = summarizeSubtaskStages(compiledPlan, taskStates);
  const revisionContract = resolveCompositeDeliveryRevision({
    revision, revisionApplicability, taskStates, compiledPlan
  });
  if (revisionContract.status !== 'ok') {
    return {
      status: revisionContract.status,
      reason: revisionContract.reason,
      stages
    };
  }
  const boundRevision = revisionContract.revision;
  for (const task of compiledPlan.tasks) {
    const recorded = manifest.tasks.find(row => row.taskId === task.id);
    const state = taskStates[task.id];
    if (!recorded || !state) {
      return { status: 'not_run', reason: 'COMPOSITE_DELIVERY_REQUIRED_TASK_MISSING', taskId: task.id };
    }
    if (canonicalJson(recorded.dependsOn ?? []) !== canonicalJson(taskDependsOn(task))) {
      return { status: 'failed', reason: 'COMPOSITE_DELIVERY_DEPENDENCY_MISMATCH', taskId: task.id };
    }
    if (state.status !== 'completed' || state.verification?.status !== 'passed' ||
        state.resultDigest !== recorded.resultDigest) {
      return {
        status: 'not_run', reason: 'COMPOSITE_DELIVERY_TASK_RESULT_UNBOUND', taskId: task.id, stages
      };
    }
    if (boundRevision) {
      const currentTaskRevision = taskRevision(state);
      if (!currentTaskRevision) {
        return { status: 'not_run', reason: 'COMPOSITE_DELIVERY_REVISION_IDENTITY_MISSING', taskId: task.id, stages };
      }
      if (currentTaskRevision !== boundRevision) {
        return { status: 'not_run', reason: 'COMPOSITE_DELIVERY_STALE_REVISION', taskId: task.id, stages };
      }
    }
    if (!requirementEvidencePresent(journalEntries, {
      projectId: compiledPlan.projectId,
      missionId: compiledPlan.missionId,
      planDigest: compiledPlan.planDigest,
      requirementContract,
      task,
      state
    })) {
      return { status: 'not_run', reason: 'COMPOSITE_DELIVERY_REQUIREMENT_EVIDENCE_MISSING', taskId: task.id };
    }
  }
  const recomputed = composeCompositeDeliveryManifest({
    compiledPlan, taskStates, requirementContract, finalArtifactDigest: manifest.finalArtifactDigest
  });
  if (!recomputed.ok || recomputed.manifest.digest !== manifest.digest) {
    return { status: 'failed', reason: recomputed.reason ?? 'COMPOSITE_DELIVERY_RECOMPUTE_MISMATCH' };
  }
  const shared = physicalFinalArtifactDigest(manifest.tasks);
  const journalPhysical = journalPhysicalArtifactDigest(journalEntries);
  if (!DIGEST.test(manifest.finalArtifactDigest ?? '') || !journalPhysical) {
    return {
      status: 'not_run',
      reason: 'COMPOSITE_DELIVERY_FINAL_ARTIFACT_UNBOUND',
      stages: { ...stages, subtasks: 'passed', integration: 'not_run' }
    };
  }
  if (manifest.finalArtifactDigest !== journalPhysical &&
      !(shared && manifest.finalArtifactDigest === shared && journalPhysical === shared)) {
    return {
      status: 'not_run',
      reason: 'COMPOSITE_DELIVERY_FINAL_ARTIFACT_MISMATCH',
      stages: { ...stages, subtasks: 'passed', integration: 'not_run' }
    };
  }
  if (manifest.finalArtifactDigest === manifest.digest) {
    return { status: 'failed', reason: 'COMPOSITE_DELIVERY_FINAL_ARTIFACT_IS_MANIFEST', stages };
  }
  const distinctArtifacts = new Set((manifest.tasks ?? []).map(task => task.artifactDigest).filter(value => DIGEST.test(value ?? '')));
  const integrated = distinctArtifacts.size <= 1 ||
    (DIGEST.test(manifest.finalArtifactDigest ?? '') && manifest.finalArtifactDigest === journalPhysical);
  if ((manifest.requiredTaskIds?.length ?? 0) > 1 && !integrated) {
    return {
      status: 'not_run',
      reason: 'COMPOSITE_DELIVERY_INTEGRATION_UNVERIFIED',
      stages: { ...stages, subtasks: 'passed', integration: 'not_run' }
    };
  }
  stages.integration = 'passed';
  if (!journalHasRunnableArtifact(journalEntries, manifest.finalArtifactDigest)) {
    return {
      status: 'not_run',
      reason: 'COMPOSITE_DELIVERY_RUNNABLE_ARTIFACT_UNVERIFIED',
      stages: { ...stages, runnable: 'not_run', delivery: 'not_run' }
    };
  }
  stages.runnable = 'passed';
  if (!journalHasIndependentArtifactVerification(journalEntries, manifest.finalArtifactDigest, boundRevision)) {
    return {
      status: 'not_run',
      reason: 'COMPOSITE_DELIVERY_ARTIFACT_VERIFICATION_MISSING',
      stages: { ...stages, independentVerification: 'not_run', delivery: 'not_run' }
    };
  }
  stages.independentVerification = 'passed';
  if (!journalHasDeliveredArtifact(journalEntries, manifest.finalArtifactDigest, boundRevision)) {
    return {
      status: 'not_run',
      reason: 'COMPOSITE_DELIVERY_ARTIFACT_NOT_DELIVERED',
      stages: { ...stages, delivery: 'not_run' }
    };
  }
  return {
    status: 'passed',
    reason: null,
    digest: manifest.digest,
    finalArtifactDigest: manifest.finalArtifactDigest,
    evaluator: COMPOSITE_DELIVERY_EVALUATOR,
    stages: { ...stages, delivery: 'passed' }
  };
}

export function findCompositeDeliveryReceipt(receipts) {
  const rows = Array.isArray(receipts) ? receipts : [];
  for (let index = rows.length - 1; index >= 0; index--) {
    const entry = rows[index];
    if (entry?.kind !== 'verification' || entry.name !== COMPOSITE_DELIVERY_VERIFICATION_NAME) continue;
    const manifest = entry.output?.manifest;
    const digest = DIGEST.test(entry.output?.resultDigest ?? '') ? entry.output.resultDigest : null;
    return { entry, manifest, digest };
  }
  return null;
}
