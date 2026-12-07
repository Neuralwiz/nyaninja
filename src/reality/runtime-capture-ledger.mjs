import { createHash } from 'node:crypto';
import { verifyRuntimeCapture } from './runtime-capture-verifier.mjs';

const validDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const sha256 = value => createHash('sha256').update(value).digest('hex');
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

/** Append a verified capture observation to the existing authoritative Evidence Ledger. */
export async function appendRuntimeCaptureEvidence({
  ledger, runId, projectId, missionId = null, environmentDigest = null, capture
} = {}) {
  if (!ledger || typeof ledger.append !== 'function' ||
      typeof runId !== 'string' || !runId.trim() ||
      typeof projectId !== 'string' || !projectId.trim() ||
      (missionId != null && (typeof missionId !== 'string' || !missionId.trim() || missionId.length > 128)) ||
      (environmentDigest != null && !validDigest(environmentDigest)) ||
      !verifyRuntimeCapture(capture)) {
    throw new Error('RUNTIME_CAPTURE_LEDGER_INPUT_INVALID');
  }
  const frameSetDigest = sha256(canonical(capture.frames.map(frame => ({
    tick: frame.tick, timestampMs: frame.timestampMs, sha256: frame.sha256
  }))));
  const references = [
    { kind: 'runtime-capture', id: capture.captureId, digest: capture.evidenceSha256 },
    { kind: 'runtime-state-gate', id: capture.trigger.id, digest: capture.trigger.stateDigest },
    { kind: 'runtime-input-events', id: capture.captureId + '-inputs', digest: sha256(canonical(capture.inputEvents)) },
    { kind: 'runtime-capture-timeline', id: capture.captureId + '-timeline', digest: sha256(canonical(capture.timeline)) },
    { kind: 'runtime-frame-set', id: capture.captureId + '-frames', digest: frameSetDigest }
  ];
  for (const frame of capture.frames.slice(0, 35)) references.push({
    kind: 'runtime-frame', id: String(frame.tick), digest: frame.sha256
  });
  for (const row of capture.timeline) {
    if (!row.engineXray) continue;
    references.push(
      { kind: 'engine-xray-snapshot', id: String(row.tick), digest: row.engineXray.snapshotSha256 },
      { kind: 'engine-xray-overlay', id: String(row.tick), digest: row.engineXray.overlaySha256 }
    );
  }
  for (const row of capture.timeline) {
    if (!row.frameArtifact) continue;
    references.push({
      kind: 'runtime-frame-png', id: String(row.tick), digest: row.frameArtifact.sha256
    });
  }
  return ledger.append({
    runId, projectId, missionId: missionId ?? null, kind: 'observation', status: 'not_run',
    subjectType: 'runtime_capture', subjectId: capture.captureId,
    artifactDigest: capture.evidenceSha256, environmentDigest, references
  });
}
