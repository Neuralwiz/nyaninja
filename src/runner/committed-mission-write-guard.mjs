/**
 * Fail-closed ordinary-chat write gate for a committed Mission plan.
 * DAG execution and Laboratory tools keep their own isolated write paths.
 */

const TERMINAL_STATES = new Set(['completed', 'failed', 'cancelled']);
const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export const COMMITTED_MISSION_REQUIRES_DAG_EXECUTION = 'COMMITTED_MISSION_REQUIRES_DAG_EXECUTION';
export const COMMITTED_MISSION_STATE_UNAVAILABLE = 'COMMITTED_MISSION_STATE_UNAVAILABLE';

export function isCommittedDagExecutionContext(context = {}) {
  return typeof context?.taskId === 'string' && TASK_ID.test(context.taskId) &&
    typeof context?.claimId === 'string' && TASK_ID.test(context.claimId);
}

export async function evaluateCommittedMissionDirectWriteBlock({
  missionId, projectId, projectCoordinator
} = {}) {
  if (!missionId || typeof projectCoordinator?.getMission !== 'function') return null;
  try {
    const mission = await projectCoordinator.getMission({ projectId, missionId });
    if (!mission?.compiledPlan || typeof mission.planDigest !== 'string') return null;
    if (TERMINAL_STATES.has(mission.state)) return null;
    return {
      status: 'blocked',
      reason: COMMITTED_MISSION_REQUIRES_DAG_EXECUTION,
      planDigest: mission.planDigest,
      recommendation: 'mission_execute_committed'
    };
  } catch {
    return { status: 'blocked', reason: COMMITTED_MISSION_STATE_UNAVAILABLE };
  }
}

export function terminalWorkspaceMutations({
  snapshotFiles = [],
  workspaceFiles = [],
  exportComplete = false,
  isWritablePath = () => true
} = {}) {
  const prior = new Map((Array.isArray(snapshotFiles) ? snapshotFiles : [])
    .filter(file => file && typeof file.path === 'string')
    .map(file => [file.path, file]));
  const current = new Map((Array.isArray(workspaceFiles) ? workspaceFiles : [])
    .filter(file => file && typeof file.path === 'string')
    .map(file => [file.path, file]));
  const mutated = [];
  const deleted = [];
  if (exportComplete === true) {
    for (const path of prior.keys()) {
      if (!current.has(path) && isWritablePath(path)) deleted.push(path);
    }
  }
  for (const [path, file] of current) {
    const previous = prior.get(path);
    if (previous?.sha256 === file.sha256) continue;
    mutated.push(path);
  }
  return {
    mutated,
    deleted,
    changed: mutated.length + deleted.length > 0
  };
}

export function blockedTerminalWorkspaceSync({
  snapshot, mutations, reason
} = {}) {
  const rejected = [...(mutations?.deleted ?? []), ...(mutations?.mutated ?? [])]
    .map(path => ({ path, reason }));
  return {
    saved: [],
    deleted: [],
    rejected,
    revision: snapshot?.revision ?? null,
    exportComplete: false,
    complete: false,
    reason
  };
}
