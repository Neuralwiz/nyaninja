/**
 * Bind Cloudflare Container snapshot handles to a creative Mission.
 * Snapshots capture filesystem state, not memory or processes.
 * Baseline snapshots belong to the image; mission snapshots belong to one job.
 */
import {
  SNAPSHOT_HANDLE_SCHEMA, canonicalJson, digestRecord
} from './creative-compute-contract.mjs';

export const SNAPSHOT_TTL_DAYS = 30;
const SHA256 = /^[a-f0-9]{64}$/;

function expired(capturedAt, now, ttlDays = SNAPSHOT_TTL_DAYS) {
  const captured = typeof capturedAt === 'number' ? capturedAt : Date.parse(capturedAt);
  if (!Number.isFinite(captured)) return true;
  // A snapshot timestamp in the future is not evidence of a valid capture.
  return captured > now || now - captured > ttlDays * 24 * 60 * 60 * 1000;
}

export function createSnapshotHandle({
  snapshotId,
  kind,
  imageIdentity = null,
  projectId,
  missionId = null,
  jobId = null,
  capturedAt = Date.now(),
  sizeBytes = null
} = {}) {
  if (typeof snapshotId !== 'string' || snapshotId.length < 8 || snapshotId.length > 128) {
    throw new Error('CREATIVE_SNAPSHOT_ID_INVALID');
  }
  if (kind !== 'baseline' && kind !== 'mission') throw new Error('CREATIVE_SNAPSHOT_KIND_INVALID');
  if (typeof projectId !== 'string' || !projectId) throw new Error('CREATIVE_PROJECT_ID_INVALID');
  if (kind === 'mission' && (typeof jobId !== 'string' || !jobId)) throw new Error('CREATIVE_SNAPSHOT_JOB_REQUIRED');
  const handle = {
    schema: SNAPSHOT_HANDLE_SCHEMA,
    snapshotId,
    kind,
    imageIdentity: typeof imageIdentity === 'string' ? imageIdentity : null,
    projectId,
    missionId: typeof missionId === 'string' ? missionId : null,
    jobId: kind === 'mission' ? jobId : null,
    capturedAt: typeof capturedAt === 'number' ? new Date(capturedAt).toISOString() : String(capturedAt),
    sizeBytes: Number.isSafeInteger(sizeBytes) ? sizeBytes : null,
    ttlDays: SNAPSHOT_TTL_DAYS,
    processesPreserved: false,
    memoryPreserved: false
  };
  handle.handleSha256 = digestRecord(handle);
  return Object.freeze(handle);
}

export function verifySnapshotHandle(handle) {
  if (handle?.schema !== SNAPSHOT_HANDLE_SCHEMA || !SHA256.test(handle.handleSha256 || '')) return false;
  const { handleSha256, ...payload } = handle;
  return digestRecord(payload) === handleSha256;
}

export function planSnapshotRestore({
  missionHandle = null,
  baselineHandle = null,
  imageIdentity = null,
  projectId = null,
  jobId = null,
  now = Date.now()
} = {}) {
  const candidates = [];
  if (missionHandle && verifySnapshotHandle(missionHandle)) candidates.push(missionHandle);
  if (baselineHandle && verifySnapshotHandle(baselineHandle)) candidates.push(baselineHandle);
  for (const handle of candidates) {
    if (expired(handle.capturedAt, now, handle.ttlDays || SNAPSHOT_TTL_DAYS)) {
      continue;
    }
    // A snapshot digest is integrity evidence, not an authorization grant:
    // scope must match the current project/job and image before restoration.
    if (typeof projectId !== 'string' || !projectId || handle.projectId !== projectId) continue;
    if (handle.kind === 'mission' &&
        (typeof jobId !== 'string' || !jobId || handle.jobId !== jobId)) continue;
    if (typeof imageIdentity !== 'string' || !imageIdentity ||
        !handle.imageIdentity || handle.imageIdentity !== imageIdentity) continue;
    return Object.freeze({
      status: 'restore',
      snapshotId: handle.snapshotId,
      kind: handle.kind,
      handle,
      reason: null
    });
  }
  if (missionHandle && expired(missionHandle.capturedAt, now)) {
    return Object.freeze({ status: 'expired', snapshotId: missionHandle.snapshotId, kind: 'mission', handle: missionHandle, reason: 'SNAPSHOT_TTL_EXPIRED' });
  }
  return Object.freeze({
    status: 'cold_start',
    snapshotId: null,
    kind: null,
    handle: null,
    reason: candidates.length ? 'SNAPSHOT_SCOPE_OR_IMAGE_MISMATCH' : 'SNAPSHOT_HANDLE_MISSING'
  });
}

export function freezeMissionEnvironment({
  job,
  missionState,
  laboratoryReceipt,
  snapshotHandle
} = {}) {
  if (!job?.jobId || !job?.projectId) throw new Error('CREATIVE_JOB_INVALID');
  if (snapshotHandle &&
      (!verifySnapshotHandle(snapshotHandle) ||
       snapshotHandle.projectId !== job.projectId ||
       (snapshotHandle.kind === 'mission' && snapshotHandle.jobId !== job.jobId))) {
    throw new Error('CREATIVE_SNAPSHOT_SCOPE_MISMATCH');
  }
  const frozen = {
    schema: 'nyaninja/creative-mission-freeze/v1',
    jobId: job.jobId,
    projectId: job.projectId,
    missionId: job.missionId ?? null,
    frozenAt: new Date().toISOString(),
    missionState: missionState && typeof missionState === 'object' ? missionState : { status: job.status ?? 'planned' },
    laboratoryReceiptSha256: laboratoryReceipt?.receiptSha256 ?? null,
    snapshot: snapshotHandle ?? null,
    filesystem: snapshotHandle ? 'snapshot_bound' : 'mission_state_only',
    processesPreserved: false
  };
  frozen.freezeSha256 = digestRecord(frozen);
  return Object.freeze(frozen);
}

export function resumeMissionEnvironment({ freeze, imageIdentity = null, now = Date.now() } = {}) {
  if (!freeze || freeze.schema !== 'nyaninja/creative-mission-freeze/v1' || !SHA256.test(freeze.freezeSha256 || '')) {
    throw new Error('CREATIVE_FREEZE_INVALID');
  }
  const { freezeSha256, ...payload } = freeze;
  if (digestRecord(payload) !== freezeSha256) throw new Error('CREATIVE_FREEZE_TAMPERED');
  const restore = planSnapshotRestore({
    missionHandle: freeze.snapshot?.kind === 'mission' ? freeze.snapshot : null,
    baselineHandle: freeze.snapshot?.kind === 'baseline' ? freeze.snapshot : null,
    imageIdentity,
    projectId: freeze.projectId,
    jobId: freeze.jobId,
    now
  });
  return Object.freeze({
    status: restore.status === 'restore' ? 'restore_planned' : restore.status,
    jobId: freeze.jobId,
    missionState: freeze.missionState,
    restore,
    filesystem: restore.status === 'restore' ? 'snapshot_pending' : 'cold_start',
    processesPreserved: false
  });
}

export function snapshotBindingDigest(value) {
  return digestRecord(canonicalJson(value || {}));
}
