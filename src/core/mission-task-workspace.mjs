import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { canonicalJson } from './journal.mjs';
import { analyzeMissionDependencyImpact } from './mission-dependency-impact.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const MAX_TASK_EDITS = 24;

function validateIdentity({ missionId, taskId, planDigest } = {}) {
  if (typeof missionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(missionId) ||
      typeof taskId !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(taskId) ||
      typeof planDigest !== 'string' || !/^[a-f0-9]{64}$/.test(planDigest)) {
    fail('MISSION_TASK_WORKSPACE_IDENTITY_INVALID');
  }
}

function normalizeEdits(edits, snapshot) {
  if (!Array.isArray(edits) || edits.length < 1 || edits.length > MAX_TASK_EDITS) {
    fail('MISSION_TASK_WORKSPACE_EDITS_INVALID');
  }
  const base = new Map(snapshot.files.map(file => [file.path, file.sha256]));
  const seen = new Set();
  return edits.map(edit => {
    if (!isRecord(edit) || !['create', 'replace', 'delete'].includes(edit.op) ||
        typeof edit.path !== 'string' || typeof edit.expectedSha256 !== 'string' &&
        edit.expectedSha256 !== null) fail('MISSION_TASK_WORKSPACE_EDIT_INVALID');
    if (seen.has(edit.path)) fail('MISSION_TASK_WORKSPACE_DUPLICATE_PATH');
    seen.add(edit.path);
    const actual = base.get(edit.path) ?? null;
    if (actual !== edit.expectedSha256) fail('MISSION_TASK_WORKSPACE_BASE_HASH_MISMATCH');
    if ((edit.op === 'create') !== (edit.expectedSha256 === null)) fail('MISSION_TASK_WORKSPACE_EXPECTED_HASH_INVALID');
    if (edit.op !== 'delete' && typeof edit.content !== 'string') fail('MISSION_TASK_WORKSPACE_CONTENT_INVALID');
    if (edit.op === 'delete' && Object.hasOwn(edit, 'content')) fail('MISSION_TASK_WORKSPACE_EDIT_INVALID');
    return edit.op === 'delete'
      ? { path: edit.path, op: edit.op, expectedSha256: edit.expectedSha256 }
      : { path: edit.path, op: edit.op, expectedSha256: edit.expectedSha256, content: edit.content };
  }).sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Capture an immutable task input from the shared project workspace. Tasks may
 * prepare their own writable materialization from this snapshot; they never
 * receive a shared mutable project directory.
 */
export async function createMissionTaskWorkspace({ workspaceStore, missionId, taskId, planDigest } = {}) {
  validateIdentity({ missionId, taskId, planDigest });
  if (typeof workspaceStore?.createExecutionSnapshot !== 'function' ||
      typeof workspaceStore?.readExecutionSnapshot !== 'function') fail('MISSION_TASK_WORKSPACE_STORE_REQUIRED');
  const snapshotRef = await workspaceStore.createExecutionSnapshot();
  const snapshot = await workspaceStore.readExecutionSnapshot({ snapshotId: snapshotRef.snapshotId });
  if (!snapshot || snapshot.revision !== snapshotRef.revision ||
      snapshot.manifestSha256 !== snapshotRef.manifestSha256) fail('MISSION_TASK_WORKSPACE_SNAPSHOT_INVALID');
  const workspaceDigest = sha256(canonicalJson({
    missionId, taskId, planDigest, snapshotId: snapshot.snapshotId,
    revision: snapshot.revision, manifestSha256: snapshot.manifestSha256
  }));
  return Object.freeze({
    schema: 'nyaninja/mission-task-workspace/v1',
    missionId, taskId, planDigest,
    baseRevision: snapshot.revision,
    baseSnapshotId: snapshot.snapshotId,
    baseSnapshotDigest: snapshot.manifestSha256,
    workspaceDigest,
    snapshot
  });
}

/**
 * Integrate a task's candidate changes only after an independent reviewer has
 * approved the exact candidate digest. The final store write is one atomic
 * whole-revision CAS, so even disjoint concurrent task results cannot silently
 * overwrite one another.
 */
export async function integrateMissionTaskWorkspaceResult({
  workspaceStore, taskWorkspace, edits, reviewCandidate, missionFence = null
} = {}) {
  if (!isRecord(taskWorkspace) || taskWorkspace.schema !== 'nyaninja/mission-task-workspace/v1') {
    fail('MISSION_TASK_WORKSPACE_INVALID');
  }
  validateIdentity(taskWorkspace);
  if (typeof workspaceStore?.applyEdits !== 'function' ||
      typeof workspaceStore?.getSnapshot !== 'function' ||
      typeof reviewCandidate !== 'function') fail('MISSION_TASK_WORKSPACE_INTEGRATION_ADAPTERS_REQUIRED');

  const snapshot = taskWorkspace.snapshot;
  if (!isRecord(snapshot) || snapshot.schema !== 'nyaninja/project-execution-snapshot/v1' ||
      snapshot.snapshotId !== taskWorkspace.baseSnapshotId ||
      snapshot.revision !== taskWorkspace.baseRevision ||
      snapshot.manifestSha256 !== taskWorkspace.baseSnapshotDigest ||
      !Array.isArray(snapshot.files)) fail('MISSION_TASK_WORKSPACE_BASE_INVALID');
  const manifestFiles = snapshot.files.map(file => {
    if (!isRecord(file) || typeof file.path !== 'string' || typeof file.content !== 'string' ||
        !Number.isSafeInteger(file.size) || !Number.isSafeInteger(file.version) ||
        sha256(file.content) !== file.sha256 || Buffer.byteLength(file.content, 'utf8') !== file.size) {
      fail('MISSION_TASK_WORKSPACE_SNAPSHOT_FILE_INVALID');
    }
    return { path: file.path, sha256: file.sha256, size: file.size, version: file.version };
  });
  const manifest = { schema: snapshot.schema, revision: snapshot.revision, files: manifestFiles };
  if (sha256(JSON.stringify(manifest)) !== snapshot.manifestSha256 ||
      sha256('nyaninja:project-execution-snapshot:v1:' + snapshot.manifestSha256).slice(0, 32) !== snapshot.snapshotId) {
    fail('MISSION_TASK_WORKSPACE_SNAPSHOT_DIGEST_MISMATCH');
  }
  const expectedWorkspaceDigest = sha256(canonicalJson({
    missionId: taskWorkspace.missionId, taskId: taskWorkspace.taskId, planDigest: taskWorkspace.planDigest,
    snapshotId: snapshot.snapshotId, revision: snapshot.revision, manifestSha256: snapshot.manifestSha256
  }));
  if (expectedWorkspaceDigest !== taskWorkspace.workspaceDigest) fail('MISSION_TASK_WORKSPACE_DIGEST_MISMATCH');
  const normalized = normalizeEdits(edits, snapshot);
  const impact = analyzeMissionDependencyImpact({ files: snapshot.files, edits: normalized });
  const candidateDigest = sha256(canonicalJson({
    schema: 'nyaninja/mission-task-candidate/v1',
    missionId: taskWorkspace.missionId, taskId: taskWorkspace.taskId,
    planDigest: taskWorkspace.planDigest, workspaceDigest: taskWorkspace.workspaceDigest,
    baseRevision: taskWorkspace.baseRevision, baseSnapshotDigest: taskWorkspace.baseSnapshotDigest,
    impactDigest: impact.digest,
    edits: normalized
  }));
  const review = await reviewCandidate({
    missionId: taskWorkspace.missionId, taskId: taskWorkspace.taskId,
    planDigest: taskWorkspace.planDigest, workspaceDigest: taskWorkspace.workspaceDigest,
    baseRevision: taskWorkspace.baseRevision, baseSnapshotDigest: taskWorkspace.baseSnapshotDigest,
    candidateDigest, impact: structuredClone(impact), edits: structuredClone(normalized)
  });
  if (!isRecord(review) || review.status !== 'passed' || review.candidateDigest !== candidateDigest ||
      typeof review.reviewer !== 'string' || !review.reviewer.trim() || review.reviewer.length > 120) {
    return { status: 'rejected', reason: 'MISSION_TASK_CANDIDATE_REVIEW_NOT_PASSED', candidateDigest, impact };
  }

  const batchId = sha256('nyaninja:mission-task-integration:v1:' +
    taskWorkspace.missionId + ':' + taskWorkspace.planDigest + ':' + taskWorkspace.taskId + ':' + candidateDigest).slice(0, 32);
  // A sibling may have integrated while this task was being reviewed. Rebase only when
  // every touched path still has the exact source hash from this task's pinned snapshot.
  // The store's revision CAS remains the final race guard; retries never weaken file-level CAS.
  let expectedRevision = taskWorkspace.baseRevision;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const receipt = await workspaceStore.applyEdits({
        batchId, expectedRevision, edits: normalized,
        ...(missionFence ? { missionRunFence: missionFence } : {})
      });
      return {
        status: 'integrated', candidateDigest, reviewer: review.reviewer, impact,
        baseRevision: taskWorkspace.baseRevision, revision: receipt.revision,
        rebased: expectedRevision !== taskWorkspace.baseRevision,
        receipt
      };
    } catch (error) {
      if (!String(error?.message ?? '').includes('PROJECT_WORKSPACE_CONCURRENT_MODIFICATION')) throw error;
      const current = await workspaceStore.getSnapshot();
      if (!isRecord(current) || !Number.isSafeInteger(current.revision) || !Array.isArray(current.files)) {
        fail('MISSION_TASK_WORKSPACE_CURRENT_SNAPSHOT_INVALID');
      }
      const currentHashes = new Map(current.files.map(file => [file.path, file.sha256]));
      const touchedPathsUnchanged = normalized.every(edit =>
        (currentHashes.get(edit.path) ?? null) === edit.expectedSha256);
      if (!touchedPathsUnchanged) {
        return { status: 'stale', reason: 'MISSION_TASK_WORKSPACE_BASE_STALE', candidateDigest };
      }
      expectedRevision = current.revision;
    }
  }
  return { status: 'stale', reason: 'MISSION_TASK_WORKSPACE_CONCURRENT_CHURN', candidateDigest };
}
