import { RunJournal } from './journal.mjs';
import { collectMissionEvidenceEntries, projectRequirementCoverage } from './requirement-coverage.mjs';
import { deriveTaskReadiness, selectReadyTasks } from './mission-task-graph.mjs';

const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Canonical fail-closed policy for the final Mission execution boundary.
 * Approval is the sole lifecycle exception and is still validated by CommanderBridge.
 */
export function evaluateMissionExecutionGate(control) {
  if (!isRecord(control)) {
    return { allowed: false, reason: 'MISSION_REQUIREMENT_CONTROL_NOT_READY', recommendation: null };
  }
  if (control.status === 'waiting_for_approval') {
    return { allowed: true, approvalRecovery: true, reason: 'OWNER_APPROVAL_REQUIRED' };
  }
  if (control.status !== 'evaluated') {
    return {
      allowed: false,
      reason: control.reason ?? 'MISSION_REQUIREMENT_CONTROL_NOT_READY',
      recommendation: control.recommendation ?? null
    };
  }
  if (control.recommendation !== 'execute_committed_mission') {
    return {
      allowed: false,
      reason: control.reason ?? 'MISSION_REQUIREMENT_WORK_NOT_DISPATCHABLE',
      recommendation: control.recommendation ?? null
    };
  }
  return { allowed: true, approvalRecovery: false, reason: null };
}

/**
 * Read the authoritative requirement/plan/task/proof state for one Mission.
 * This is a projection over existing Durable Object state and RunJournals;
 * it creates no second task registry, journal or progress store.
 */
export async function readMissionRequirementControl({ coordinator, projectId, missionId } = {}) {
  if (typeof coordinator?.getMission !== 'function' ||
      typeof coordinator?.getMissionTaskStates !== 'function') {
    fail('MISSION_REQUIREMENT_CONTROL_COORDINATOR_INVALID');
  }
  if (typeof projectId !== 'string' || !projectId.trim() ||
      typeof missionId !== 'string' || !missionId.trim()) {
    fail('MISSION_REQUIREMENT_CONTROL_IDENTITY_INVALID');
  }

  const mission = await coordinator.getMission({ projectId, missionId });
  if (!isRecord(mission) || mission.projectId !== projectId || mission.missionId !== missionId) {
    fail('MISSION_REQUIREMENT_CONTROL_MISSION_NOT_FOUND');
  }

  if (mission.state === 'waiting_for_input') {
    return Object.freeze({
      schema: 'nyaninja/mission-requirement-control/v1',
      status: 'waiting_for_input',
      missionId, projectId, missionState: mission.state,
      gameDesign: mission.requirementContract?.gameDesign ?? null,
      recommendation: 'await_owner_input',
      reason: 'OWNER_INPUT_REQUIRED',
      requirements: []
    });
  }
  if (mission.state === 'waiting_for_approval') {
    return Object.freeze({
      schema: 'nyaninja/mission-requirement-control/v1',
      status: 'waiting_for_approval',
      missionId, projectId, missionState: mission.state,
      gameDesign: mission.requirementContract?.gameDesign ?? null,
      recommendation: 'await_owner_approval',
      reason: 'OWNER_APPROVAL_REQUIRED',
      approval: mission.pendingApproval ?? null,
      requirements: []
    });
  }
  const contract = mission.requirementContract ?? null;
  if (!contract) {
    return Object.freeze({
      schema: 'nyaninja/mission-requirement-control/v1',
      status: 'not_registered',
      missionId, projectId, missionState: mission.state,
      planStatus: mission.compiledPlan ? 'committed' : 'not_committed',
      recommendation: 'register_requirements',
      reason: 'OWNER_REQUIREMENT_CONTRACT_NOT_REGISTERED',
      requirements: []
    });
  }

  if (!mission.compiledPlan || typeof mission.planDigest !== 'string' ||
      mission.compiledPlan.planDigest !== mission.planDigest) {
    return Object.freeze({
      schema: 'nyaninja/mission-requirement-control/v1',
      status: 'plan_missing',
      missionId, projectId, missionState: mission.state,
      contractDigest: contract.digest ?? null,
      gameDesign: contract.gameDesign ?? null,
      planStatus: 'not_committed',
      recommendation: 'commit_requirement_mapped_plan',
      reason: 'MISSION_PLAN_NOT_COMMITTED',
      requirements: contract.objectives.map(objective => ({
        id: objective.id, sourceText: objective.sourceText, outcome: objective.outcome,
        importance: objective.importance, status: 'not_planned', taskIds: [],
        reasons: ['NO_COMMITTED_MISSION_PLAN']
      }))
    });
  }

  const taskStates = await coordinator.getMissionTaskStates({
    projectId, missionId, planDigest: mission.planDigest
  });
  if (!isRecord(taskStates)) fail('MISSION_REQUIREMENT_CONTROL_TASK_STATES_INVALID');
  if (typeof coordinator.listMissionEvents !== 'function' ||
      typeof coordinator.listJournalEntries !== 'function') {
    fail('MISSION_REQUIREMENT_CONTROL_PROOF_STORE_UNAVAILABLE');
  }

  const events = await coordinator.listMissionEvents({ projectId, missionId, limit: 500 });
  if (!Array.isArray(events) || events.length >= 500) {
    fail('MISSION_REQUIREMENT_CONTROL_EVENT_HISTORY_INCOMPLETE');
  }
  const runIds = [...new Set(events
    .filter(event => event?.type === 'mission.agent_run_started')
    .map(event => event?.payload?.runId)
    .filter(value => typeof value === 'string' && value.trim()))];
  if (runIds.length > 64) fail('MISSION_REQUIREMENT_CONTROL_RUN_LIMIT_EXCEEDED');

  const journalStore = { list: prefix => coordinator.listJournalEntries({ prefix }) };
  const journals = [];
  for (const runId of runIds) {
    const journal = new RunJournal({ runId, store: journalStore, projectId, missionId });
    await journal.hydrate();
    journals.push(journal);
  }
  const journalView = {
    entries: collectMissionEvidenceEntries(journals),
    verify: async () => {
      const results = await Promise.all(journals.map(journal => journal.verify()));
      return results.every(Boolean);
    }
  };
  const coverage = await projectRequirementCoverage({
    contract, compiledPlan: mission.compiledPlan, taskStates, journal: journalView
  });

  // Reuse Mission's canonical dependency/readiness engine. Only ready tasks are offered;
  // running work consumes parallelism slots and is never suggested for duplicate dispatch.
  const readiness = deriveTaskReadiness(mission.compiledPlan, taskStates);
  const activeCount = readiness.filter(item => item.status === 'running').length;
  const dispatchAllowed = ['planned', 'executing'].includes(mission.state);
  const nextTaskIds = dispatchAllowed
    ? selectReadyTasks(mission.compiledPlan, taskStates, activeCount)
    : [];

  const blocked = coverage.requirements.some(row => row.status === 'blocked');
  const unmapped = coverage.requirements.some(row => row.status === 'not_planned');
  const requiresReconciliation = ['paused', 'needs_reconciliation', 'cancelling', 'verifying'].includes(mission.state);
  const terminal = ['completed', 'failed', 'cancelled'].includes(mission.state);
  let recommendation = 'execute_committed_mission';
  let reason = 'REMAINING_REQUIREMENTS';
  // Mission lifecycle state takes precedence over task-level hints. A paused or
  // terminal Mission must never be presented as ordinary runnable work.
  if (requiresReconciliation) {
    recommendation = 'reconcile_mission_before_execution';
    reason = 'MISSION_REQUIRES_RECONCILIATION';
  } else if (terminal && coverage.summary.remaining > 0) {
    recommendation = 'inspect_requirement_proof_gap';
    reason = 'MISSION_TERMINAL_WITH_UNVERIFIED_REQUIREMENTS';
  } else if (blocked) {
    recommendation = 'inspect_blocked_tasks';
    reason = 'MISSION_TASK_BLOCKED';
  } else if (unmapped) {
    recommendation = 'repair_requirement_mapping';
    reason = 'REQUIREMENT_NOT_MAPPED';
  } else if (coverage.summary.remaining === 0) {
    recommendation = 'no_requirement_work_remaining';
    reason = 'ALL_REQUIREMENTS_VERIFIED';
  }

  return Object.freeze({
    schema: 'nyaninja/mission-requirement-control/v1',
    status: 'evaluated',
    missionId, projectId, missionState: mission.state,
    planDigest: mission.planDigest,
    contractDigest: coverage.contractDigest,
    sourceDigest: coverage.sourceDigest,
    gameDesign: contract.gameDesign ?? null,
    // An empty run set means execution has not emitted a journal yet; it is not proof of journal integrity.
    journalIntegrity: journals.length > 0 ? coverage.journalIntegrity : 'not_started',
    summary: coverage.summary,
    readiness,
    nextTaskIds,
    recommendation, reason,
    requirements: coverage.requirements.map(row => ({
      id: row.id, sourceText: row.sourceText, outcome: row.outcome,
      importance: row.importance, status: row.status,
      taskIds: row.taskIds, verifiedTaskIds: row.verifiedTaskIds,
      missingEvidenceTaskIds: row.missingEvidenceTaskIds,
      evidenceRefs: row.evidenceRefs, reasons: row.reasons
    }))
  });
}
