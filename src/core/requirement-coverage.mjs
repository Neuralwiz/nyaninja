import { createHash } from 'node:crypto';
import { verifyEvidenceEntry } from './evidence-ledger.mjs';
import { verifyCompiledMissionPlan } from './mission-task-graph.mjs';
import { canonicalJson } from './journal.mjs';

const DIGEST = /^[a-f0-9]{64}$/;
const PROOF_KINDS = new Set(['test', 'build', 'runtime', 'browser', 'experiment', 'observation']);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };

/** Workspace results bind the file sha256; Laboratory verify binds the checkout patch digest. */
export function boundTaskArtifactDigest(result) {
  if (DIGEST.test(result?.artifactDigest ?? '')) return result.artifactDigest;
  if (DIGEST.test(result?.sha256 ?? '')) return result.sha256;
  if (DIGEST.test(result?.patchSha256 ?? '')) return result.patchSha256;
  return null;
}

/** A later workspace edit invalidates a previously verified file digest. */
export async function workspaceTaskEvidenceCurrent(project, taskStates) {
  if (typeof project?.readWorkspaceFile !== 'function' || !taskStates || typeof taskStates !== 'object') {
    return true;
  }
  for (const state of Object.values(taskStates)) {
    const path = typeof state?.result?.path === 'string' ? state.result.path : null;
    const sha256 = state?.result?.sha256;
    if (!path || !DIGEST.test(sha256 ?? '')) continue;
    try {
      const current = await project.readWorkspaceFile({ path });
      if (current?.sha256 !== sha256) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Merge evidence from the Mission's per-run journals without allowing an evidenceId
 * collision to hide a conflicting receipt. Identical retries are safely deduplicated.
 */
export function collectMissionEvidenceEntries(journals) {
  if (!Array.isArray(journals) || journals.some(journal => !Array.isArray(journal?.entries))) {
    fail('REQUIREMENT_COVERAGE_JOURNALS_INVALID');
  }
  const byId = new Map();
  for (const journal of journals) {
    for (const entry of journal.entries) {
      if (entry?.kind !== 'evidence') continue;
      const evidenceId = entry.input?.evidence?.evidenceId;
      if (typeof evidenceId !== 'string' || !/^ev_[A-Za-z0-9_-]{1,120}$/.test(evidenceId)) {
        fail('REQUIREMENT_EVIDENCE_ID_INVALID');
      }
      const key = evidenceId;
      const existing = byId.get(key);
      if (existing) {
        // The evidence payload alone is not the whole receipt identity. A copied
        // payload attached to a different run/project/Mission envelope must not be
        // silently deduplicated as an identical retry.
        const identity = item => canonicalJson({
          runId: item.runId ?? null,
          projectId: item.projectId ?? null,
          missionId: item.missionId ?? null,
          evidence: item.input?.evidence ?? null,
          signature: item.output?.signature ?? null,
          signatureStatus: item.output?.signatureStatus ?? null
        });
        if (identity(existing) !== identity(entry)) {
          fail('REQUIREMENT_EVIDENCE_ID_COLLISION');
        }
        continue;
      }
      byId.set(key, entry);
    }
  }
  return [...byId.values()];
}

/** Read-only requirement projection over the existing Mission plan, task store and RunJournal. */
export async function projectRequirementCoverage({ contract, compiledPlan, taskStates, journal, verificationOptions = {} } = {}) {
  if (!isRecord(contract) || !['nyaninja/game-requirement-contract/v1', 'nyaninja/requirement-contract/v1'].includes(contract.schema) ||
      typeof contract.intent !== 'string' || !contract.intent.trim() ||
      !Array.isArray(contract.objectives) || !DIGEST.test(contract.digest ?? '') ||
      !DIGEST.test(contract.sourceDigest ?? '') ||
      createHash('sha256').update(contract.intent).digest('hex') !== contract.sourceDigest) {
    fail('REQUIREMENT_COVERAGE_CONTRACT_INVALID');
  }
  const contractBody = {
    schema: contract.schema, intent: contract.intent, objectives: contract.objectives,
    sourceDigest: contract.sourceDigest
  };
  if (createHash('sha256').update(JSON.stringify(contractBody)).digest('hex') !== contract.digest) {
    fail('REQUIREMENT_COVERAGE_CONTRACT_DIGEST_MISMATCH');
  }
  if (!verifyCompiledMissionPlan(compiledPlan)) fail('REQUIREMENT_COVERAGE_PLAN_INVALID');
  if (!isRecord(taskStates)) fail('REQUIREMENT_COVERAGE_TASK_STATES_INVALID');
  if (!journal || !Array.isArray(journal.entries) || typeof journal.verify !== 'function') fail('REQUIREMENT_COVERAGE_JOURNAL_REQUIRED');
  if (!(await journal.verify())) fail('REQUIREMENT_COVERAGE_JOURNAL_INTEGRITY_INVALID');

  const objectiveIds = new Set();
  for (const objective of contract.objectives) {
    if (!isRecord(objective) || typeof objective.id !== 'string' ||
        !/^[a-z][a-z0-9._-]{1,63}$/.test(objective.id) ||
        typeof objective.sourceText !== 'string' || !contract.intent.includes(objective.sourceText) ||
        typeof objective.outcome !== 'string' || !objective.outcome.trim() ||
        typeof objective.importance !== 'number' || !Number.isFinite(objective.importance) || objective.importance < 0 || objective.importance > 1 ||
        objectiveIds.has(objective.id)) fail('REQUIREMENT_COVERAGE_OBJECTIVE_INVALID');
    objectiveIds.add(objective.id);
  }
  for (const task of compiledPlan.tasks) {
    for (const requirementId of task.requirementIds ?? []) {
      if (!objectiveIds.has(requirementId)) fail('REQUIREMENT_COVERAGE_UNKNOWN_REQUIREMENT');
    }
  }

  const evidenceEntries = journal.entries.filter(entry => entry.kind === 'evidence');
  const requirements = contract.objectives.map(objective => {
    const tasks = compiledPlan.tasks.filter(task => (task.requirementIds ?? []).includes(objective.id));
    const taskIds = tasks.map(task => task.id);
    const verifiedTaskIds = [];
    const missingEvidenceTaskIds = [];
    const blockers = [];
    let hardBlocked = false;
    const evidenceRefs = [];

    if (tasks.length === 0) return {
      id: objective.id, sourceText: objective.sourceText, outcome: objective.outcome,
      importance: objective.importance, status: 'not_planned', taskIds: [],
      verifiedTaskIds: [], missingEvidenceTaskIds: [], evidenceRefs: [],
      reasons: ['NO_MISSION_TASK_MAPPED']
    };

    for (const task of tasks) {
      const state = taskStates[task.id];
      if (!state) { blockers.push({ taskId: task.id, reason: 'TASK_NOT_STARTED' }); continue; }
      if (['failed', 'blocked', 'unknown', 'cancelled'].includes(state.status)) {
        blockers.push({ taskId: task.id, reason: state.reason || ('TASK_' + state.status.toUpperCase()) });
        hardBlocked = true;
        continue;
      }
      if (state.status !== 'completed') {
        blockers.push({ taskId: task.id, reason: state.status === 'running' ? 'TASK_IN_PROGRESS' : 'TASK_NOT_COMPLETED' });
        continue;
      }
      if (state.verification?.status !== 'passed') {
        const verificationStatus = state.verification?.status;
        const reason = state.verification?.reason || 'INDEPENDENT_VERIFICATION_NOT_PASSED';
        blockers.push({ taskId: task.id, reason });
        if (verificationStatus === 'failed' || verificationStatus === 'unknown') hardBlocked = true;
        continue;
      }
      const resultDigest = state.resultDigest;
      if (!DIGEST.test(resultDigest ?? '')) {
        blockers.push({ taskId: task.id, reason: 'TASK_RESULT_DIGEST_MISSING' });
        hardBlocked = true;
        continue;
      }
      verifiedTaskIds.push(task.id);
      const matching = evidenceEntries.filter(entry => {
        const evidence = entry.input?.evidence;
        if (!isRecord(evidence) || evidence.schema !== 'nyaninja/evidence/v1' ||
            evidence.projectId !== compiledPlan.projectId || evidence.missionId !== compiledPlan.missionId ||
            entry.runId !== evidence.runId || entry.projectId !== evidence.projectId || entry.missionId !== evidence.missionId ||
            evidence.status !== 'passed' || !PROOF_KINDS.has(evidence.kind) ||
            evidence.subject?.type !== 'requirement' || evidence.subject?.id !== objective.id ||
            evidence.digests?.source !== contract.sourceDigest ||
            evidence.digests?.artifact !== boundTaskArtifactDigest(state.result) ||
            evidence.digests?.evaluator !== state.verification?.evaluatorDigest ||
            !DIGEST.test(evidence.digests?.artifact ?? '') ||
            !DIGEST.test(evidence.digests?.evaluator ?? '')) return false;
        const refs = Array.isArray(evidence.references) ? evidence.references : [];
        return refs.some(ref => ref.kind === 'mission_plan' && ref.id === compiledPlan.planDigest && ref.digest === compiledPlan.planDigest) &&
          refs.some(ref => ref.kind === 'mission_task' && ref.id === task.id && ref.digest === resultDigest);
      }).filter(entry => verifyEvidenceEntry(entry, verificationOptions).valid);

      if (matching.length === 0) missingEvidenceTaskIds.push(task.id);
      else for (const entry of matching) {
        const checked = verifyEvidenceEntry(entry, verificationOptions);
        evidenceRefs.push({
          evidenceId: entry.input.evidence.evidenceId,
          journalReceiptId: entry.id,
          journalReceiptHash: entry.hash,
          taskId: task.id,
          resultDigest,
          artifactDigest: entry.input.evidence.digests.artifact,
          evaluatorDigest: entry.input.evidence.digests.evaluator,
          authenticity: checked.authenticity
        });
      }
    }

    const allTasksVerified = verifiedTaskIds.length === tasks.length;
    const allEvidencePresent = allTasksVerified && missingEvidenceTaskIds.length === 0;
    const status = allEvidencePresent ? 'verified'
      : hardBlocked ? 'blocked'
      : verifiedTaskIds.length > 0 ? 'partial'
      : blockers.length === tasks.length && blockers.every(item => item.reason === 'TASK_NOT_STARTED') ? 'planned'
      : 'in_progress';
    const reasons = [
      ...blockers.map(item => item.reason),
      ...missingEvidenceTaskIds.map(taskId => 'PASSED_TASK_WITHOUT_BOUND_PROOF:' + taskId)
    ];
    return {
      id: objective.id, sourceText: objective.sourceText, outcome: objective.outcome,
      importance: objective.importance, status, taskIds, verifiedTaskIds,
      missingEvidenceTaskIds, evidenceRefs, reasons
    };
  });

  const statuses = ['verified', 'partial', 'in_progress', 'planned', 'blocked', 'not_planned'];
  const counts = Object.fromEntries(statuses.map(status => [status, requirements.filter(row => row.status === status).length]));
  return Object.freeze({
    schema: 'nyaninja/requirement-coverage/v1',
    missionId: compiledPlan.missionId,
    projectId: compiledPlan.projectId,
    planDigest: compiledPlan.planDigest,
    contractDigest: contract.digest,
    sourceDigest: contract.sourceDigest,
    journalIntegrity: 'verified',
    summary: Object.freeze({
      total: requirements.length, verified: counts.verified,
      remaining: requirements.length - counts.verified, counts: Object.freeze(counts)
    }),
    requirements: Object.freeze(requirements.map(row => Object.freeze({
      ...row, taskIds: Object.freeze(row.taskIds), verifiedTaskIds: Object.freeze(row.verifiedTaskIds),
      missingEvidenceTaskIds: Object.freeze(row.missingEvidenceTaskIds),
      evidenceRefs: Object.freeze(row.evidenceRefs), reasons: Object.freeze(row.reasons)
    })))
  });
}
