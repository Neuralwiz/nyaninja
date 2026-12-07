import { createHash } from 'node:crypto';
import { verifyRuntimeCapture } from './runtime-capture-verifier.mjs';
import {
  createEngineXrayOverlay, verifyEngineXraySnapshot
} from './engine-xray.mjs';

export const EVIDENCE_PACKET_SCHEMA = 'nyaninja/evidence-packet/v1';
const digestPattern = /^[a-f0-9]{64}$/;
const sha256 = value => createHash('sha256').update(value).digest('hex');

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

function relativePngPath(value) {
  return typeof value === 'string' && value.length <= 240 &&
    /^runtime-capture\/[a-zA-Z0-9._/-]+\.png$/.test(value) &&
    !value.split('/').some(part => part === '.' || part === '..');
}

function validVector3(value) {
  return value == null || (value && [value.x, value.y, value.z].every(Number.isFinite));
}

function positionDelta(current, previous) {
  if (!current || !previous) return null;
  return {
    x: current.x - previous.x,
    y: current.y - previous.y,
    z: current.z - previous.z
  };
}

function sameVector(left, right) {
  if (left == null || right == null) return left === right;
  return left.x === right.x && left.y === right.y && left.z === right.z;
}

/** Build a deterministic, model-free evidence packet from one verified capture. */
export function createEvidencePacket({
  capture, missionId = null, imageArtifacts, engineXraySamples
} = {}) {
  if (!verifyRuntimeCapture(capture) ||
      !Array.isArray(imageArtifacts) || imageArtifacts.length !== capture.frames.length ||
      !Array.isArray(engineXraySamples) || engineXraySamples.length !== capture.frames.length ||
      capture.frames.length < 4 || capture.frames.length > 8) {
    throw new Error('EVIDENCE_PACKET_INPUT_INVALID');
  }

  const imagesByTick = new Map();
  for (const artifact of imageArtifacts) {
    if (!artifact || !Number.isSafeInteger(artifact.tick) ||
        !relativePngPath(artifact.file) || !digestPattern.test(artifact.sha256 ?? '') ||
        !Number.isSafeInteger(artifact.byteLength) || artifact.byteLength < 64 ||
        artifact.byteLength > 8 * 1024 * 1024 || imagesByTick.has(artifact.tick)) {
      throw new Error('EVIDENCE_PACKET_IMAGE_ARTIFACT_INVALID');
    }
    imagesByTick.set(artifact.tick, artifact);
  }

  const xrayByTick = new Map();
  for (const sample of engineXraySamples) {
    const snapshot = sample?.snapshot;
    const overlay = sample?.overlay;
    if (!verifyEngineXraySnapshot(snapshot) || !overlay ||
        overlay.sourceSnapshotSha256 !== snapshot.snapshotSha256 ||
        overlay.tick !== snapshot.tick || overlay.timestampMs !== snapshot.timestampMs ||
        canonical(createEngineXrayOverlay(snapshot)) !== canonical(overlay) ||
        xrayByTick.has(snapshot.tick)) {
      throw new Error('EVIDENCE_PACKET_ENGINE_XRAY_INVALID');
    }
    xrayByTick.set(snapshot.tick, { snapshot, overlay });
  }

  const triggerTick = capture.trigger.tick;
  const filmstrip = [];
  const timeline = [];
  const criticFindings = [];

  for (let index = 0; index < capture.frames.length; index++) {
    const frame = capture.frames[index];
    const row = capture.timeline[index];
    const image = imagesByTick.get(frame.tick);
    const xray = xrayByTick.get(frame.tick);
    if (!image || !xray || row.tick !== frame.tick ||
        row.timestampMs !== frame.timestampMs ||
        image.sha256 !== row.frameArtifact?.sha256 ||
        image.byteLength !== row.frameArtifact?.byteLength ||
        image.file !== imageArtifacts.find(item => item.tick === frame.tick)?.file ||
        row.engineXray?.snapshotSha256 !== xray.snapshot.snapshotSha256 ||
        row.engineXray?.overlaySha256 !== xray.overlay.overlaySha256 ||
        xray.snapshot.timestampMs !== frame.timestampMs) {
      throw new Error('EVIDENCE_PACKET_FRAME_BINDING_INVALID');
    }

    if (!validVector3(row.position) || !validVector3(row.velocity)) {
      throw new Error('EVIDENCE_PACKET_RUNTIME_VECTOR_INVALID');
    }
    const role = frame.tick < triggerTick ? 'before' :
      frame.tick === triggerTick ? 'trigger' : 'after';
    filmstrip.push({
      frameIndex: index, tick: frame.tick, timestampMs: frame.timestampMs,
      role, width: frame.width, height: frame.height,
      image: { file: image.file, sha256: image.sha256, byteLength: image.byteLength },
      engineXray: {
        snapshotSha256: xray.snapshot.snapshotSha256,
        overlaySha256: xray.overlay.overlaySha256,
        entityIds: xray.snapshot.entities.map(entity => entity.id).sort()
      }
    });
    timeline.push({
      tick: row.tick, timestampMs: row.timestampMs,
      eventSeq: row.eventSeq, input: row.input,
      position: row.position,
      positionDelta: positionDelta(row.position, index ? capture.timeline[index - 1].position : null),
      velocity: row.velocity,
      collisionEvents: row.collisionEvents,
      gateTrigger: row.gateTrigger,
      engineXray: row.engineXray
    });

    for (const event of row.collisionEvents) {
      if (event.penetration > 0) criticFindings.push({
        kind: 'deterministic_observation',
        code: 'ENGINE_COLLISION_PENETRATION',
        tick: row.tick, timestampMs: row.timestampMs,
        entityA: event.entityA, entityB: event.entityB,
        penetration: event.penetration, eventSeq: event.seq
      });
    }
  }

  criticFindings.unshift({
    kind: 'deterministic_gate_finding',
    code: capture.trigger.code,
    tick: capture.trigger.tick,
    timestampMs: capture.trigger.timestampMs,
    eventSeq: capture.trigger.eventSeq,
    stateDigest: capture.trigger.stateDigest
  });

  if (filmstrip.filter(frame => frame.role === 'trigger').length !== 1 ||
      !filmstrip.some(frame => frame.role === 'before') ||
      !filmstrip.some(frame => frame.role === 'after')) {
    throw new Error('EVIDENCE_PACKET_TEMPORAL_COVERAGE_INVALID');
  }

  if (missionId != null && (typeof missionId !== 'string' || !missionId.trim() || missionId.length > 128)) {
    throw new Error('EVIDENCE_PACKET_MISSION_ID_INVALID');
  }
  const body = {
    schema: EVIDENCE_PACKET_SCHEMA,
    ...(missionId ? { missionId } : {}),
    captureId: capture.captureId,
    captureDigest: capture.evidenceSha256,
    trigger: {
      code: capture.trigger.code, tick: capture.trigger.tick,
      timestampMs: capture.trigger.timestampMs, eventSeq: capture.trigger.eventSeq,
      stateDigest: capture.trigger.stateDigest
    },
    filmstrip,
    timeline,
    criticFindings,
    epistemic: {
      deterministicObservations: true,
      modelHypotheses: 0,
      modelCalls: 0
    }
  };
  return Object.freeze({ ...body, packetSha256: sha256(canonical(body)) });
}

/** Verify packet digest and the same-tick links across images, runtime and X-Ray. */
export function verifyEvidencePacket(packet) {
  try {
    if (!packet || packet.schema !== EVIDENCE_PACKET_SCHEMA ||
        (packet.missionId != null && (typeof packet.missionId !== 'string' || !packet.missionId.trim() || packet.missionId.length > 128)) ||
        typeof packet.captureId !== 'string' || !packet.captureId.trim() ||
        !digestPattern.test(packet.captureDigest ?? '') ||
        !digestPattern.test(packet.packetSha256 ?? '') ||
        !Array.isArray(packet.filmstrip) || packet.filmstrip.length < 4 || packet.filmstrip.length > 8 ||
        !Array.isArray(packet.timeline) || packet.timeline.length !== packet.filmstrip.length ||
        !packet.trigger || typeof packet.trigger.code !== 'string' || !packet.trigger.code.trim() ||
        !Number.isSafeInteger(packet.trigger.tick) || !Number.isFinite(packet.trigger.timestampMs) ||
        !Number.isSafeInteger(packet.trigger.eventSeq) || packet.trigger.eventSeq < 1 ||
        !digestPattern.test(packet.trigger.stateDigest ?? '') ||
        !Array.isArray(packet.criticFindings) || !packet.criticFindings.length ||
        packet.epistemic?.deterministicObservations !== true ||
        packet.epistemic?.modelHypotheses !== 0 || packet.epistemic?.modelCalls !== 0) return false;

    let previousTick = -1, previousTimestamp = -1;
    let triggerRows = 0, before = 0, after = 0;
    for (let index = 0; index < packet.filmstrip.length; index++) {
      const frame = packet.filmstrip[index], row = packet.timeline[index];
      if (!frame || !row || frame.frameIndex !== index ||
          !Number.isSafeInteger(frame.tick) || frame.tick <= previousTick ||
          !Number.isFinite(frame.timestampMs) || frame.timestampMs <= previousTimestamp ||
          row.tick !== frame.tick || row.timestampMs !== frame.timestampMs ||
          !['before', 'trigger', 'after'].includes(frame.role) ||
          !Number.isInteger(frame.width) || frame.width < 1 ||
          !Number.isInteger(frame.height) || frame.height < 1 ||
          !frame.image || !relativePngPath(frame.image.file) ||
          !digestPattern.test(frame.image.sha256 ?? '') ||
          !Number.isSafeInteger(frame.image.byteLength) || frame.image.byteLength < 64 ||
          frame.image.byteLength > 8 * 1024 * 1024 ||
          !frame.engineXray ||
          !digestPattern.test(frame.engineXray.snapshotSha256 ?? '') ||
          !digestPattern.test(frame.engineXray.overlaySha256 ?? '') ||
          !Array.isArray(frame.engineXray.entityIds) || frame.engineXray.entityIds.length > 10_000 ||
          frame.engineXray.entityIds.some((id, entityIndex, ids) =>
            typeof id !== 'string' || !id.trim() || id.length > 160 ||
            (entityIndex > 0 && id.localeCompare(ids[entityIndex - 1]) <= 0))) return false;
      const expectedRole = frame.tick < packet.trigger.tick ? 'before' :
        frame.tick === packet.trigger.tick ? 'trigger' : 'after';
      if (frame.role !== expectedRole) return false;
      if (frame.role === 'trigger') {
        triggerRows++;
        if (frame.tick !== packet.trigger.tick || frame.timestampMs !== packet.trigger.timestampMs) return false;
      }
      if (frame.role === 'before') before++;
      if (frame.role === 'after') after++;
      const previousPosition = index ? packet.timeline[index - 1].position : null;
      if (!sameVector(row.positionDelta, positionDelta(row.position, previousPosition)) ||
          !Array.isArray(row.input) || !Array.isArray(row.collisionEvents)) return false;
      if (row.engineXray?.mode !== 'engine_truth' || row.engineXray?.tick !== row.tick ||
          row.engineXray?.timestampMs !== row.timestampMs ||
          row.engineXray?.snapshotSha256 !== frame.engineXray.snapshotSha256 ||
          row.engineXray?.overlaySha256 !== frame.engineXray.overlaySha256 ||
          !validVector3(row.position) || !validVector3(row.velocity) ||
          (index === 0 ? row.positionDelta !== null : !validVector3(row.positionDelta))) return false;
      previousTick = frame.tick;
      previousTimestamp = frame.timestampMs;
    }
    const gateFinding = packet.criticFindings[0];
    if (triggerRows !== 1 || before < 1 || after < 1 ||
        gateFinding?.kind !== 'deterministic_gate_finding' ||
        gateFinding?.code !== packet.trigger.code ||
        gateFinding?.tick !== packet.trigger.tick ||
        gateFinding?.timestampMs !== packet.trigger.timestampMs ||
        gateFinding?.eventSeq !== packet.trigger.eventSeq ||
        gateFinding?.stateDigest !== packet.trigger.stateDigest) return false;
    for (const finding of packet.criticFindings.slice(1)) {
      if (finding.kind !== 'deterministic_observation' ||
          finding.code !== 'ENGINE_COLLISION_PENETRATION' ||
          !Number.isSafeInteger(finding.tick) || !Number.isFinite(finding.timestampMs) ||
          typeof finding.entityA !== 'string' || typeof finding.entityB !== 'string' ||
          !Number.isFinite(finding.penetration) || finding.penetration <= 0 ||
          !Number.isSafeInteger(finding.eventSeq)) return false;
    }

    const { packetSha256, ...body } = packet;
    return sha256(canonical(body)) === packetSha256;
  } catch {
    return false;
  }
}

/** Append the packet's digest graph to the same authoritative Evidence Ledger. */
export async function appendEvidencePacket({
  ledger, runId, projectId, missionId = null, environmentDigest = null, packet
} = {}) {
  if (!ledger || typeof ledger.append !== 'function' ||
      typeof runId !== 'string' || !runId.trim() ||
      typeof projectId !== 'string' || !projectId.trim() ||
      (missionId != null && (typeof missionId !== 'string' || !missionId.trim() || missionId.length > 128)) ||
      (packet?.missionId != null && packet.missionId !== missionId) ||
      (environmentDigest != null && !digestPattern.test(environmentDigest)) ||
      !verifyEvidencePacket(packet)) {
    throw new Error('EVIDENCE_PACKET_LEDGER_INPUT_INVALID');
  }
  const references = [
    { kind: 'runtime-capture', id: packet.captureId, digest: packet.captureDigest },
    { kind: 'evidence-packet', id: packet.captureId + '-packet', digest: packet.packetSha256 }
  ];
  for (const frame of packet.filmstrip) {
    references.push(
      { kind: 'runtime-frame-png', id: String(frame.tick), digest: frame.image.sha256 },
      { kind: 'engine-xray-snapshot', id: String(frame.tick), digest: frame.engineXray.snapshotSha256 },
      { kind: 'engine-xray-overlay', id: String(frame.tick), digest: frame.engineXray.overlaySha256 }
    );
  }
  return ledger.append({
    runId, projectId, missionId: missionId ?? null, kind: 'observation', status: 'not_run',
    subjectType: 'evidence_packet', subjectId: packet.captureId,
    artifactDigest: packet.packetSha256, environmentDigest, references
  });
}
