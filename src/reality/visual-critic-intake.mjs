import { createHash } from 'node:crypto';
import { REPAIR_DIAGNOSTIC_OPERATIONS } from '../repair/diagnostic-executor.mjs';
import { selectRepairExperiment } from '../repair/experiment-planner.mjs';
import { verifyEvidencePacket } from './evidence-packet.mjs';

export const VISUAL_CRITIC_EVIDENCE_SCHEMA = 'nyaninja/visual-critic-evidence/v1';
export const VISUAL_CRITIC_RESPONSE_SCHEMA = 'nyaninja/visual-critic-response/v1';
export const VISUAL_CRITIC_INTAKE_SCHEMA = 'nyaninja/visual-critic-intake/v1';

const DIGEST = /^[a-f0-9]{64}$/;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']' :
  value && typeof value === 'object' ? '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}' :
    JSON.stringify(value);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const exactKeys = (value, keys) => record(value) &&
  Object.keys(value).sort().join('|') === [...keys].sort().join('|');
const clean = (value, max) => typeof value === 'string'
  ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max)
  : '';

function parseResponse(response) {
  if (typeof response === 'string') {
    if (response.length > 32_000) throw new Error('VISUAL_CRITIC_RESPONSE_TOO_LARGE');
    try { response = JSON.parse(response); } catch { throw new Error('VISUAL_CRITIC_RESPONSE_JSON_INVALID'); }
  }
  return response;
}

/** Build bounded VLM context from one verified, same-tick evidence packet. */
export function createVisualCriticEvidence({ packet } = {}) {
  if (!verifyEvidencePacket(packet)) throw new Error('VISUAL_CRITIC_EVIDENCE_PACKET_INVALID');
  const body = {
    schema: VISUAL_CRITIC_EVIDENCE_SCHEMA,
    packetSha256: packet.packetSha256,
    trigger: packet.trigger,
    frames: packet.filmstrip.map(frame => ({
      frameIndex: frame.frameIndex, tick: frame.tick, timestampMs: frame.timestampMs,
      role: frame.role, frameSha256: frame.image.sha256, imageArtifact: frame.image.file,
      engineXray: {
        trust: 'adapter_declared_requires_runtime_probe',
        snapshotSha256: frame.engineXray.snapshotSha256,
        overlaySha256: frame.engineXray.overlaySha256,
        entityIds: frame.engineXray.entityIds
      }
    })),
    timeline: packet.timeline,
    criticFindings: packet.criticFindings,
    allowedDiagnosticLevers: Object.entries(REPAIR_DIAGNOSTIC_OPERATIONS)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([kind, operation]) => ({
        kind, risk: operation.risk, mode: operation.mode, budgetMs: operation.budgetMs
      })),
    responseContract: {
      schema: VISUAL_CRITIC_RESPONSE_SCHEMA, maxObservations: 8,
      requiredObservationFields: ['id', 'frameIndex', 'tick', 'frameSha256', 'entityId', 'observation', 'hypothesis', 'lever'],
      requiredLeverFields: ['kind', 'action', 'expectedIfTrue', 'expectedIfFalse'],
      rule: 'Bind every observation to an exact supplied frame, tick, frame digest and entity. Use one supplied diagnostic operation and make distinct falsifiable predictions. Do not claim a diagnosis is proven.'
    }
  };
  return Object.freeze({ ...body, evidenceSha256: sha256(canonical(body)) });
}

/** Validate VLM output and hand hypotheses to the existing deterministic experiment planner. */
export function validateVisualCriticResponse({ packet, evidence, response, modelId, modelEpoch, engineEpoch } = {}) {
  if (!verifyEvidencePacket(packet) || !evidence ||
      evidence.schema !== VISUAL_CRITIC_EVIDENCE_SCHEMA || evidence.packetSha256 !== packet.packetSha256 ||
      !DIGEST.test(evidence.evidenceSha256 ?? '') ||
      typeof modelId !== 'string' || !modelId.trim() || modelId.length > 160 ||
      typeof modelEpoch !== 'string' || !modelEpoch.trim() || modelEpoch.length > 160 ||
      typeof engineEpoch !== 'string' || !engineEpoch.trim() || engineEpoch.length > 160) {
    throw new Error('VISUAL_CRITIC_INTAKE_BINDING_INVALID');
  }
  const { evidenceSha256, ...evidenceBody } = evidence;
  const expectedEvidence = createVisualCriticEvidence({ packet });
  const { evidenceSha256: expectedEvidenceSha256, ...expectedEvidenceBody } = expectedEvidence;
  if (sha256(canonical(evidenceBody)) !== evidenceSha256 ||
      evidenceSha256 !== expectedEvidenceSha256 ||
      canonical(evidenceBody) !== canonical(expectedEvidenceBody)) {
    throw new Error('VISUAL_CRITIC_EVIDENCE_DIGEST_INVALID');
  }
  const value = parseResponse(response);
  if (!exactKeys(value, ['schema', 'packetSha256', 'observations']) ||
      value.schema !== VISUAL_CRITIC_RESPONSE_SCHEMA || value.packetSha256 !== packet.packetSha256 ||
      !Array.isArray(value.observations) || value.observations.length < 1 || value.observations.length > 8) {
    throw new Error('VISUAL_CRITIC_RESPONSE_SCHEMA_INVALID');
  }
  const seen = new Set();
  const hypotheses = value.observations.map(item => {
    if (!exactKeys(item, ['id', 'frameIndex', 'tick', 'frameSha256', 'entityId', 'observation', 'hypothesis', 'lever']) ||
        !exactKeys(item.lever, ['kind', 'action', 'expectedIfTrue', 'expectedIfFalse'])) {
      throw new Error('VISUAL_CRITIC_OBSERVATION_SCHEMA_INVALID');
    }
    const frame = Number.isSafeInteger(item.frameIndex) ? packet.filmstrip[item.frameIndex] : null;
    const id = clean(item.id, 100), entityId = clean(item.entityId, 160);
    const observation = clean(item.observation, 1200), statement = clean(item.hypothesis, 1600);
    const kind = clean(item.lever.kind, 80), action = clean(item.lever.action, 500);
    const expectedIfTrue = clean(item.lever.expectedIfTrue, 500);
    const expectedIfFalse = clean(item.lever.expectedIfFalse, 500);
    if (!id || seen.has(id) || !frame || item.tick !== frame.tick ||
        item.frameSha256 !== frame.image.sha256 || !entityId ||
        !frame.engineXray.entityIds.includes(entityId) || !observation || !statement ||
        !Object.hasOwn(REPAIR_DIAGNOSTIC_OPERATIONS, kind) || !action ||
        !expectedIfTrue || !expectedIfFalse || expectedIfTrue === expectedIfFalse) {
      throw new Error('VISUAL_CRITIC_OBSERVATION_BINDING_INVALID');
    }
    seen.add(id);
    return Object.freeze({
      id: 'visual_' + id, statement, status: 'unconfirmed',
      supportingSignals: ['VISUAL_EVIDENCE:' + packet.packetSha256, 'FRAME:' + item.frameIndex + ':' + frame.image.sha256],
      contradictorySignals: [],
      observation: Object.freeze({
        frameIndex: item.frameIndex, tick: frame.tick, frameSha256: frame.image.sha256, entityId, text: observation
      }),
      discriminatingExperiment: Object.freeze({
        kind, action, expectedIfTrue, expectedIfFalse,
        risk: REPAIR_DIAGNOSTIC_OPERATIONS[kind].risk
      })
    });
  });
  const experimentPlan = selectRepairExperiment({ hypotheses });
  const body = {
    schema: VISUAL_CRITIC_INTAKE_SCHEMA, status: 'hypotheses_validated', decision: 'not_a_diagnosis',
    packetSha256: packet.packetSha256, evidenceSha256,
    model: { id: modelId.trim(), epoch: modelEpoch.trim() },
    environment: { engineEpoch: engineEpoch.trim(), engineXrayTrust: 'adapter_declared_requires_runtime_probe' },
    hypotheses, experimentPlan,
    execution: { status: 'planned_not_run', executorDispatch: 'not_requested', promotion: 'not_authorized' }
  };
  return Object.freeze({ ...body, intakeSha256: sha256(canonical(body)) });
}

export function verifyVisualCriticIntake(intake) {
  try {
    if (!intake || intake.schema !== VISUAL_CRITIC_INTAKE_SCHEMA ||
        intake.status !== 'hypotheses_validated' || intake.decision !== 'not_a_diagnosis' ||
        !DIGEST.test(intake.packetSha256 ?? '') || !DIGEST.test(intake.evidenceSha256 ?? '') ||
        !DIGEST.test(intake.intakeSha256 ?? '') || intake.execution?.status !== 'planned_not_run' ||
        intake.execution?.executorDispatch !== 'not_requested' || intake.execution?.promotion !== 'not_authorized' ||
        !Array.isArray(intake.hypotheses) || intake.hypotheses.length < 1 || intake.hypotheses.length > 8) return false;
    const { intakeSha256, ...body } = intake;
    return sha256(canonical(body)) === intakeSha256;
  } catch { return false; }
}
