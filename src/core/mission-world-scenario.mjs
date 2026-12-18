import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const MISSION_WORLD_SCENARIO_SCHEMA = 'nyaninja/mission-world-scenario/v1';
export const MISSION_WORLD_RECEIPT_SCHEMA = 'nyaninja/mission-world-receipt/v1';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };
const digestPattern = /^[a-f0-9]{64}$/;
const commitPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const deepFreeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
};
const boundedRecord = (value, code, maxBytes = 65536) => {
  if (!isRecord(value) || Buffer.byteLength(canonicalJson(value), 'utf8') > maxBytes) fail(code);
  return structuredClone(value);
};
const requireText = (value, pattern, code, max = 160) => {
  if (typeof value !== 'string' || value.length > max || !pattern.test(value)) fail(code);
  return value;
};
const requireDigest = (value, code) => requireText(value, digestPattern, code, 64);
const requirePositiveInt = (value, max, code) => {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) fail(code);
  return value;
};

function normalizeScenario(input) {
  if (!isRecord(input)) fail('MISSION_WORLD_SCENARIO_INVALID');
  const missionId = requireText(input.missionId, identifier, 'MISSION_WORLD_MISSION_ID_INVALID');
  const taskId = requireText(input.taskId, /^[a-z][a-z0-9_-]{0,63}$/, 'MISSION_WORLD_TASK_ID_INVALID');
  const candidateId = requireText(input.candidateId, identifier, 'MISSION_WORLD_CANDIDATE_ID_INVALID');
  const baseSha = requireText(input.baseSha, commitPattern, 'MISSION_WORLD_BASE_SHA_INVALID', 64);
  const candidateSha = requireText(input.candidateSha, commitPattern, 'MISSION_WORLD_CANDIDATE_SHA_INVALID', 64);
  const world = input.world;
  if (!isRecord(world)) fail('MISSION_WORLD_IDENTITY_INVALID');
  const normalizedWorld = {
    digest: requireDigest(world.digest, 'MISSION_WORLD_DIGEST_INVALID'),
    engine: requireText(world.engine, identifier, 'MISSION_WORLD_ENGINE_INVALID'),
    engineVersion: requireText(world.engineVersion, /^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,63}$/, 'MISSION_WORLD_ENGINE_VERSION_INVALID'),
    adapterVersion: requireText(world.adapterVersion, /^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,63}$/, 'MISSION_WORLD_ADAPTER_VERSION_INVALID')
  };
  const scenario = input.scenario;
  if (!isRecord(scenario)) fail('MISSION_WORLD_SCENARIO_DEFINITION_INVALID');
  const initialState = boundedRecord(scenario.initialState, 'MISSION_WORLD_INITIAL_STATE_INVALID');
  const actions = scenario.actions;
  if (!Array.isArray(actions) || actions.length > 256 || actions.some(action => !isRecord(action))) {
    fail('MISSION_WORLD_ACTIONS_INVALID');
  }
  const normalizedActions = structuredClone(actions);
  if (Buffer.byteLength(canonicalJson(normalizedActions), 'utf8') > 65536) fail('MISSION_WORLD_ACTIONS_TOO_LARGE');
  const environment = boundedRecord(scenario.environment ?? {}, 'MISSION_WORLD_ENVIRONMENT_INVALID', 16384);
  const limits = scenario.limits;
  if (!isRecord(limits)) fail('MISSION_WORLD_LIMITS_INVALID');
  const normalizedLimits = {
    maxSteps: requirePositiveInt(limits.maxSteps, 1000000, 'MISSION_WORLD_STEP_LIMIT_INVALID'),
    maxWallMs: requirePositiveInt(limits.maxWallMs, 900000, 'MISSION_WORLD_WALL_LIMIT_INVALID'),
    maxMemoryMb: requirePositiveInt(limits.maxMemoryMb, 4096, 'MISSION_WORLD_MEMORY_LIMIT_INVALID')
  };
  const acceptance = input.acceptance;
  if (!isRecord(acceptance) || !Array.isArray(acceptance.invariants) ||
      acceptance.invariants.length < 1 || acceptance.invariants.length > 64) {
    fail('MISSION_WORLD_ACCEPTANCE_INVALID');
  }
  const invariantIds = new Set();
  const invariants = acceptance.invariants.map(row => {
    if (!isRecord(row)) fail('MISSION_WORLD_INVARIANT_INVALID');
    const id = requireText(row.id, /^[a-z][a-z0-9_-]{0,63}$/, 'MISSION_WORLD_INVARIANT_ID_INVALID');
    if (invariantIds.has(id)) fail('MISSION_WORLD_INVARIANT_DUPLICATE');
    invariantIds.add(id);
    return { id, description: requireText(row.description, /^[\s\S]{1,500}$/, 'MISSION_WORLD_INVARIANT_DESCRIPTION_INVALID', 500) };
  });
  const evaluator = {
    id: requireText(acceptance.evaluatorId, identifier, 'MISSION_WORLD_EVALUATOR_ID_INVALID'),
    digest: requireDigest(acceptance.evaluatorDigest, 'MISSION_WORLD_EVALUATOR_DIGEST_INVALID')
  };
  const leaseFence = input.leaseFence;
  if (!isRecord(leaseFence) ||
      requireText(leaseFence.missionId, identifier, 'MISSION_WORLD_LEASE_MISSION_INVALID') !== missionId ||
      !requireText(leaseFence.runId, identifier, 'MISSION_WORLD_LEASE_RUN_INVALID') ||
      !Number.isSafeInteger(leaseFence.revision) || leaseFence.revision < 1) {
    fail('MISSION_WORLD_LEASE_FENCE_INVALID');
  }
  const scenarioBody = {
    id: requireText(scenario.id, identifier, 'MISSION_WORLD_SCENARIO_ID_INVALID'),
    version: requireText(scenario.version, /^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,63}$/, 'MISSION_WORLD_SCENARIO_VERSION_INVALID'),
    seed: Number.isSafeInteger(scenario.seed) && scenario.seed >= 0 && scenario.seed <= 0xffffffff
      ? scenario.seed : fail('MISSION_WORLD_SEED_INVALID'),
    initialState,
    initialStateDigest: sha256(canonicalJson(initialState)),
    actions: normalizedActions,
    actionsDigest: sha256(canonicalJson(normalizedActions)),
    environment,
    environmentDigest: sha256(canonicalJson(environment)),
    limits: normalizedLimits
  };
  const experimentBody = {
    world: normalizedWorld,
    scenario: {
      id: scenarioBody.id, version: scenarioBody.version, seed: scenarioBody.seed,
      initialStateDigest: scenarioBody.initialStateDigest, actionsDigest: scenarioBody.actionsDigest,
      environmentDigest: scenarioBody.environmentDigest, limits: normalizedLimits
    },
    acceptance: { evaluator, invariants }
  };
  const body = {
    schema: MISSION_WORLD_SCENARIO_SCHEMA,
    missionId, taskId, candidateId, baseSha, candidateSha,
    world: normalizedWorld, scenario: scenarioBody,
    acceptance: { evaluator, invariants },
    leaseFence: { missionId: leaseFence.missionId, runId: leaseFence.runId, revision: leaseFence.revision },
    experimentDigest: sha256(canonicalJson(experimentBody))
  };
  return { ...body, scenarioDigest: sha256(canonicalJson(body)) };
}

export function createMissionWorldScenario(input) {
  return deepFreeze(normalizeScenario(input));
}

export function verifyMissionWorldScenario(scenario) {
  try {
    if (!isRecord(scenario) || scenario.schema !== MISSION_WORLD_SCENARIO_SCHEMA) return false;
    const { scenarioDigest, ...stored } = scenario;
    if (!isRecord(stored.acceptance?.evaluator)) return false;
    const input = {
      ...stored,
      acceptance: {
        evaluatorId: stored.acceptance.evaluator.id,
        evaluatorDigest: stored.acceptance.evaluator.digest,
        invariants: stored.acceptance.invariants
      }
    };
    const expected = normalizeScenario(input);
    return scenarioDigest === expected.scenarioDigest &&
      canonicalJson(scenario) === canonicalJson(expected);
  } catch {
    return false;
  }
}

/** Build a receipt only from a completed, identity-bound world execution. */
export function createMissionWorldReceipt({ scenario, execution } = {}) {
  if (!verifyMissionWorldScenario(scenario)) fail('MISSION_WORLD_SCENARIO_NOT_VERIFIED');
  if (!isRecord(execution)) fail('MISSION_WORLD_EXECUTION_INVALID');
  const status = ['completed', 'failed', 'unknown', 'not_run'].includes(execution.status)
    ? execution.status : fail('MISSION_WORLD_EXECUTION_STATUS_INVALID');
  const candidateSha = requireText(execution.candidateSha, commitPattern, 'MISSION_WORLD_EXECUTION_CANDIDATE_INVALID', 64);
  const worldDigest = requireDigest(execution.worldDigest, 'MISSION_WORLD_EXECUTION_WORLD_INVALID');
  const evaluatorDigest = requireDigest(execution.evaluatorDigest, 'MISSION_WORLD_EXECUTION_EVALUATOR_INVALID');
  if (candidateSha !== scenario.candidateSha || worldDigest !== scenario.world.digest ||
      evaluatorDigest !== scenario.acceptance.evaluator.digest) fail('MISSION_WORLD_EXECUTION_IDENTITY_MISMATCH');
  const telemetryDigest = execution.telemetryDigest == null
    ? null : requireDigest(execution.telemetryDigest, 'MISSION_WORLD_TELEMETRY_DIGEST_INVALID');
  const artifactDigests = execution.artifactDigests ?? [];
  if (!Array.isArray(artifactDigests) || artifactDigests.length > 32 ||
      artifactDigests.some(value => !digestPattern.test(value))) fail('MISSION_WORLD_ARTIFACT_DIGESTS_INVALID');
  const rows = Array.isArray(execution.invariants) ? execution.invariants : [];
  const rowIds = rows.map(row => isRecord(row) ? row.id : null);
  if (new Set(rowIds).size !== rowIds.length) fail('MISSION_WORLD_INVARIANT_DUPLICATE_RESULT');
  const byId = new Map(rows.filter(isRecord).map(row => [row.id, row]));
  const invariantResults = scenario.acceptance.invariants.map(expected => {
    const row = byId.get(expected.id);
    const result = ['passed', 'failed', 'unknown', 'not_run'].includes(row?.status) ? row.status : 'unknown';
    const evidenceDigest = row?.evidenceDigest == null ? null :
      requireDigest(row.evidenceDigest, 'MISSION_WORLD_INVARIANT_EVIDENCE_INVALID');
    return { id: expected.id, status: result, evidenceDigest };
  });
  const hasUnexpected = rows.some(row => !isRecord(row) ||
    !scenario.acceptance.invariants.some(expected => expected.id === row.id));
  if (hasUnexpected) fail('MISSION_WORLD_INVARIANT_SET_MISMATCH');
  let outcome = status === 'failed' ? 'failed' : status === 'unknown' ? 'unknown' :
    status === 'not_run' ? 'not_run' :
    invariantResults.some(row => row.status === 'failed') ? 'failed' :
    invariantResults.every(row => row.status === 'passed' && row.evidenceDigest) && telemetryDigest
      ? 'passed' : 'unknown';
  const body = {
    schema: MISSION_WORLD_RECEIPT_SCHEMA,
    missionId: scenario.missionId, taskId: scenario.taskId, candidateId: scenario.candidateId,
    baseSha: scenario.baseSha, candidateSha: scenario.candidateSha,
    worldDigest: scenario.world.digest, scenarioDigest: scenario.scenarioDigest,
    experimentDigest: scenario.experimentDigest,
    evaluatorDigest: scenario.acceptance.evaluator.digest,
    status: outcome, executionStatus: status,
    telemetryDigest, artifactDigests: [...artifactDigests].sort(),
    invariants: invariantResults,
    leaseFence: scenario.leaseFence
  };
  return deepFreeze({ ...body, receiptDigest: sha256(canonicalJson(body)) });
}

/** Candidate scenarios are comparable only when all non-candidate experiment inputs match. */
export function compareMissionWorldScenarios(scenarios) {
  if (!Array.isArray(scenarios) || scenarios.length < 2 || scenarios.length > 6 ||
      !scenarios.every(verifyMissionWorldScenario)) fail('MISSION_WORLD_COMPARISON_INPUT_INVALID');
  const digests = new Set(scenarios.map(row => row.experimentDigest));
  if (digests.size !== 1) fail('MISSION_WORLD_COMPARISON_SCENARIO_MISMATCH');
  const missionIds = new Set(scenarios.map(row => row.missionId));
  const baseShas = new Set(scenarios.map(row => row.baseSha));
  const leaseFences = new Set(scenarios.map(row => canonicalJson(row.leaseFence)));
  if (missionIds.size !== 1 || baseShas.size !== 1 || leaseFences.size !== 1) {
    fail('MISSION_WORLD_COMPARISON_SCOPE_MISMATCH');
  }
  if (new Set(scenarios.map(row => row.candidateId)).size !== scenarios.length) {
    fail('MISSION_WORLD_COMPARISON_CANDIDATES_NOT_UNIQUE');
  }
  return deepFreeze({
    schema: 'nyaninja/mission-world-comparison/v1',
    experimentDigest: scenarios[0].experimentDigest,
    candidates: scenarios.map(row => ({
      candidateId: row.candidateId, candidateSha: row.candidateSha,
      scenarioDigest: row.scenarioDigest
    }))
  });
}
