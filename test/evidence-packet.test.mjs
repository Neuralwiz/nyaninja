import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRuntimeTriggeredCaptureBuffer } from '../src/reality/runtime-capture.mjs';
import {
  createEngineXrayCapabilities, createEngineXraySnapshot, createEngineXrayOverlay
} from '../src/reality/engine-xray.mjs';
import {
  createEvidencePacket, verifyEvidencePacket, appendEvidencePacket
} from '../src/reality/evidence-packet.mjs';
import { createEvidenceLedger, verifyEvidenceJournal } from '../src/core/evidence-ledger.mjs';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';
import { createVisualCriticEvidence, validateVisualCriticResponse, verifyVisualCriticIntake, VISUAL_CRITIC_RESPONSE_SCHEMA } from '../src/reality/visual-critic-intake.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const vector = (x, y, z) => ({ x, y, z });
const capabilities = createEngineXrayCapabilities({
  adapterId: 'fixture/packet-engine',
  engine: 'NyaNinjaFixture2D', engineVersion: '1',
  authoritativeStateRead: true, deterministic: true, readOnly: true,
  supportsColliders: true, supportsCollisionEvents: true,
  supportsRaycasts: false, supportsVelocityVectors: true, supportsDepth: true
});

function makeFixture() {
  const buffer = createRuntimeTriggeredCaptureBuffer({
    capacity: 8, preRollMs: 100, postRollMs: 200,
    maxFrameBytes: 64, maxRetainedBytes: 1024
  });
  const imageArtifacts = [];
  const engineXraySamples = [];
  let completed = null;

  for (let tick = 1; tick <= 4; tick++) {
    const timestampMs = tick * 100;
    const position = vector(tick, 0, 0);
    const collisionEvents = tick === 2 ? [{
      seq: 1, tick, timestampMs, entityA: 'player', entityB: 'wall',
      phase: 'begin', normal: vector(-1, 0, 0), penetration: 0.25, impulse: 2
    }] : [];
    const snapshot = createEngineXraySnapshot({
      capabilities, tick, timestampMs, worldDigest: sha('world-' + tick),
      entities: [
        { id: 'player', kind: 'player', position, velocity: vector(1, 0, 0),
          scale: vector(1, 1, 1), zDepth: 0,
          collider: { shape: 'sphere', radius: 0.4 } },
        { id: 'wall', kind: 'obstacle', position: vector(4, 0, 0),
          velocity: vector(0, 0, 0), scale: vector(1, 1, 1), zDepth: 0,
          collider: { shape: 'aabb', halfExtents: vector(0.5, 1, 1) } }
      ],
      collisionEvents
    });
    const overlay = createEngineXrayOverlay(snapshot);
    const pngSha256 = sha('png-' + tick);
    const frameArtifact = {
      format: 'image/png', tick, timestampMs,
      sha256: pngSha256, byteLength: 128
    };
    imageArtifacts.push({
      tick, file: 'runtime-capture/frame-' + tick + '.png',
      sha256: pngSha256, byteLength: 128
    });
    engineXraySamples.push({ snapshot, overlay });

    const data = new Uint8ClampedArray(16).fill(tick);
    const result = buffer.push({
      tick, timestampMs,
      frame: { width: 2, height: 2, data },
      telemetry: {
        tick, timestampMs,
        player: { position, velocity: vector(1, 0, 0) },
        renderer: { fps: 60 },
        collisionEvents,
        frameArtifact,
        engineXray: {
          mode: 'engine_truth', tick, timestampMs,
          snapshotSha256: snapshot.snapshotSha256,
          overlaySha256: overlay.overlaySha256
        }
      }
    });
    if (tick === 2) {
      assert.equal(buffer.trigger({
        id: 'packet-capture-1', code: 'ANTI_HIT_FAILURE',
        source: 'RuntimeStateGate', tick, timestampMs,
        eventSeq: 1, stateDigest: sha('gate-state')
      }).status, 'capturing');
    }
    if (result.completed.length) completed = result.completed[0];
  }
  return { capture: completed, imageArtifacts, engineXraySamples };
}

test('Evidence Packet builds a four-frame filmstrip with same-tick images, X-Ray and runtime deltas', () => {
  const fixture = makeFixture();
  const packet = createEvidencePacket(fixture);
  assert.equal(verifyEvidencePacket(packet), true);
  assert.equal(packet.filmstrip.length, 4);
  assert.deepEqual(packet.filmstrip.map(frame => frame.role), ['before', 'trigger', 'after', 'after']);
  assert.deepEqual(packet.timeline[1].positionDelta, vector(1, 0, 0));
  assert.ok(packet.criticFindings.some(item => item.code === 'ANTI_HIT_FAILURE'));
  assert.ok(packet.criticFindings.some(item => item.code === 'ENGINE_COLLISION_PENETRATION'));
  assert.equal(packet.epistemic.modelCalls, 0);
  assert.equal(packet.epistemic.modelHypotheses, 0);
});

test('Evidence Packet rejects altered image digests, wrong-tick X-Ray and incomplete temporal coverage', () => {
  const fixture = makeFixture();
  const packet = createEvidencePacket(fixture);
  const tampered = {
    ...packet,
    filmstrip: packet.filmstrip.map((frame, index) => index === 0
      ? { ...frame, image: { ...frame.image, sha256: sha('forged') } } : frame)
  };
  assert.equal(verifyEvidencePacket(tampered), false);
  assert.throws(() => createEvidencePacket({
    ...fixture,
    imageArtifacts: fixture.imageArtifacts.map((item, index) => index === 0
      ? { ...item, sha256: sha('wrong-image') } : item)
  }), /EVIDENCE_PACKET_FRAME_BINDING_INVALID/);
  assert.throws(() => createEvidencePacket({
    ...fixture,
    engineXraySamples: fixture.engineXraySamples.map((item, index) => index === 0
      ? { ...item, overlay: { ...item.overlay, tick: 99 } } : item)
  }), /EVIDENCE_PACKET_ENGINE_XRAY_INVALID/);
  assert.throws(() => createEvidencePacket({
    ...fixture,
    engineXraySamples: fixture.engineXraySamples.map((item, index) => index === 0
      ? { ...item, overlay: {
        ...item.overlay,
        primitives: item.overlay.primitives.map((primitive, primitiveIndex) =>
          primitiveIndex === 0 ? { ...primitive, entityId: 'forged' } : primitive)
      } } : item)
  }), /EVIDENCE_PACKET_ENGINE_XRAY_INVALID/);
});

test('Evidence Packet appends a verifiable digest graph to the existing Evidence Ledger', async () => {
  const fixture = makeFixture();
  const packet = createEvidencePacket(fixture);
  const journal = new RunJournal({ runId: 'evidence-packet-run', store: memoryJournalStore() });
  const ledger = createEvidenceLedger({ journal });
  const entry = await appendEvidencePacket({
    ledger, runId: 'evidence-packet-run', projectId: 'browser-game', missionId: 'mission-packet-1',
    packet
  });
  assert.equal(entry.evidence.status, 'not_run');
  assert.equal(entry.evidence.missionId, 'mission-packet-1');
  assert.equal(entry.evidence.digests.artifact, packet.packetSha256);
  assert.ok(entry.evidence.references.some(ref => ref.kind === 'runtime-frame-png'));
  assert.ok(entry.evidence.references.some(ref => ref.kind === 'engine-xray-snapshot'));
  assert.ok(entry.evidence.references.some(ref => ref.kind === 'engine-xray-overlay'));
  const verified = await verifyEvidenceJournal(journal);
  assert.equal(verified.integrity, 'verified');
  assert.equal(verified.entriesChecked, 1);
  await assert.rejects(appendEvidencePacket({ ledger, runId: 'evidence-packet-run', projectId: 'browser-game', missionId: ' ', packet }), /EVIDENCE_PACKET_LEDGER_INPUT_INVALID/);
});

test('Visual Critic evidence binds VLM context to exact packet, frames, entities and trusted diagnostic levers', () => {
  const packet = createEvidencePacket(makeFixture());
  const evidence = createVisualCriticEvidence({ packet });
  assert.equal(evidence.packetSha256, packet.packetSha256);
  assert.equal(evidence.frames[1].engineXray.trust, 'adapter_declared_requires_runtime_probe');
  assert.deepEqual(evidence.frames[1].engineXray.entityIds, ['player', 'wall']);
  assert.ok(evidence.allowedDiagnosticLevers.some(item => item.kind === 'rebind_runtime_evidence'));
});

test('Visual Critic rejects hallucinated frame/entity, arbitrary commands and non-falsifiable levers', () => {
  const packet = createEvidencePacket(makeFixture());
  const evidence = createVisualCriticEvidence({ packet });
  const observation = {
    id: 'penetration', frameIndex: 1, tick: 2, frameSha256: packet.filmstrip[1].image.sha256,
    entityId: 'player', observation: 'Player collider penetrates the wall.',
    hypothesis: 'Collision response may not resolve penetration on contact.',
    lever: { kind: 'reproduce_external_failure', action: 'Reproduce the exact same-tick collision on unchanged baseline.',
      expectedIfTrue: 'The same penetration is observed again.', expectedIfFalse: 'The baseline does not reproduce the penetration.' }
  };
  const response = { schema: VISUAL_CRITIC_RESPONSE_SCHEMA, packetSha256: packet.packetSha256, observations: [observation] };
  const intake = validateVisualCriticResponse({ packet, evidence, response, modelId: 'fixture-vlm', modelEpoch: 'vlm-1', engineEpoch: 'fixture-engine-1' });
  assert.equal(verifyVisualCriticIntake(intake), true);
  assert.equal(intake.decision, 'not_a_diagnosis');
  assert.equal(intake.execution.status, 'planned_not_run');
  assert.equal(intake.experimentPlan.selected.kind, 'reproduce_external_failure');
  assert.throws(() => validateVisualCriticResponse({ packet, evidence,
    response: { ...response, observations: [{ ...observation, tick: 999 }] },
    modelId: 'fixture-vlm', modelEpoch: 'vlm-1', engineEpoch: 'fixture-engine-1' }), /VISUAL_CRITIC_OBSERVATION_BINDING_INVALID/);
  assert.throws(() => validateVisualCriticResponse({ packet, evidence,
    response: { ...response, observations: [{ ...observation, entityId: 'imaginary' }] },
    modelId: 'fixture-vlm', modelEpoch: 'vlm-1', engineEpoch: 'fixture-engine-1' }), /VISUAL_CRITIC_OBSERVATION_BINDING_INVALID/);
  assert.throws(() => validateVisualCriticResponse({ packet, evidence,
    response: { ...response, observations: [{ ...observation, lever: { ...observation.lever, kind: 'run_shell', action: 'rm -rf /' } }] },
    modelId: 'fixture-vlm', modelEpoch: 'vlm-1', engineEpoch: 'fixture-engine-1' }), /VISUAL_CRITIC_OBSERVATION_BINDING_INVALID/);
  assert.throws(() => validateVisualCriticResponse({ packet, evidence,
    response: { ...response, observations: [{ ...observation, lever: { ...observation.lever, expectedIfFalse: observation.lever.expectedIfTrue } }] },
    modelId: 'fixture-vlm', modelEpoch: 'vlm-1', engineEpoch: 'fixture-engine-1' }), /VISUAL_CRITIC_OBSERVATION_BINDING_INVALID/);
});

test('Visual Critic intake binds model epoch and rejects mutated or mismatched evidence', () => {
  const packet = createEvidencePacket(makeFixture());
  const evidence = createVisualCriticEvidence({ packet });
  const response = { schema: VISUAL_CRITIC_RESPONSE_SCHEMA, packetSha256: packet.packetSha256, observations: [{
    id: 'contact', frameIndex: 1, tick: 2, frameSha256: packet.filmstrip[1].image.sha256,
    entityId: 'wall', observation: 'Collision impulse appears inconsistent.',
    hypothesis: 'Contact response may be applying an incorrect impulse.',
    lever: { kind: 'collect_missing_evidence', action: 'Collect pinned runtime evidence for the same collision.',
      expectedIfTrue: 'Runtime evidence contains a mismatched contact impulse.',
      expectedIfFalse: 'Runtime evidence confirms the recorded contact impulse.' }
  }] };
  const intake = validateVisualCriticResponse({ packet, evidence, response, modelId: 'vlm-a', modelEpoch: 'vlm-1', engineEpoch: 'fixture-engine-1' });
  assert.equal(verifyVisualCriticIntake(intake), true);
  assert.equal(verifyVisualCriticIntake({ ...intake, model: { id: 'vlm-b', epoch: 'engine-2/model-2' } }), false);
  assert.throws(() => validateVisualCriticResponse({ packet, evidence: { ...evidence, packetSha256: '0'.repeat(64) },
    response, modelId: 'vlm-a', modelEpoch: 'vlm-1', engineEpoch: 'fixture-engine-1' }), /VISUAL_CRITIC_INTAKE_BINDING_INVALID/);
});
