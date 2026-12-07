import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';
import { inspectProjectIntelligence } from '../core/project-intelligence.mjs';
import { validateAdapterContractDescriptor } from '../core/adapter-contract.mjs';
import { buildRepairEvidenceGraph } from '../repair/evidence-graph.mjs';

export const PROJECT_MATH_LAB_SCHEMA = 'nyaninja/project-math-lab/v1';
export const PROJECT_MATH_PLAN_SCHEMA = 'nyaninja/project-math-plan/v1';
const SHA256 = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40,64}$/i;
const MAX_TOTAL_ROUNDS = 20_000;
const MAX_ADAPTER_SOURCE_BYTES = 256 * 1024;
const fail = code => { throw new Error(code); };
const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const validPin = value => isRecord(value) && typeof value.id === 'string' && value.id.trim().length > 0 &&
  value.id.length <= 120 && SHA256.test(value.sha256 ?? '');
const clean = value => String(value ?? '').replace(/[^a-zA-Z0-9_.:/-]+/g, '_').slice(0, 140) || 'unspecified';

function validateProjectSnapshot(snapshot) {
  if (!isRecord(snapshot) || typeof snapshot.id !== 'string' || !snapshot.id || snapshot.id.length > 160 ||
      !SHA256.test(snapshot.manifestSha256 ?? '') ||
      !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0 ||
      !COMMIT.test(snapshot.sourceCommitSha ?? '')) fail('PROJECT_MATH_SNAPSHOT_INVALID');
  return Object.freeze({ id: snapshot.id, manifestSha256: snapshot.manifestSha256,
    revision: snapshot.revision, sourceCommitSha: snapshot.sourceCommitSha.toLowerCase() });
}

function validateSeeds(trainSeeds, holdoutSeeds, priorSeeds) {
  if (!Array.isArray(trainSeeds) || !trainSeeds.length || trainSeeds.length > 32 ||
      !trainSeeds.every(seed => typeof seed === 'string' && seed.length > 0 && seed.length <= 160) ||
      new Set(trainSeeds).size !== trainSeeds.length) fail('PROJECT_MATH_TRAIN_SEEDS_INVALID');
  if (!Array.isArray(holdoutSeeds) || !holdoutSeeds.length || holdoutSeeds.length > 32 ||
      !holdoutSeeds.every(seed => typeof seed === 'string' && seed.length > 0 && seed.length <= 160) ||
      new Set(holdoutSeeds).size !== holdoutSeeds.length) fail('PROJECT_MATH_HOLDOUT_SEEDS_INVALID');
  const previous = new Set(Array.isArray(priorSeeds) ? priorSeeds : []);
  if (trainSeeds.length + holdoutSeeds.length > 32 ||
      new Set([...trainSeeds, ...holdoutSeeds]).size !== trainSeeds.length + holdoutSeeds.length ||
      holdoutSeeds.some(seed => previous.has(seed))) fail('PROJECT_MATH_HOLDOUT_SEEDS_NOT_FRESH');
  return { trainSeeds: [...trainSeeds], holdoutSeeds: [...holdoutSeeds] };
}

export function createProjectMathPlan({
  project, adapter, adapterSourceSha256, evaluator, runner, environment,
  trainSeeds, holdoutSeeds, priorSeeds = [], roundsPerSeed
} = {}) {
  const snapshot = validateProjectSnapshot(project);
  if (!isRecord(adapter) || adapter.status !== 'descriptor_validated') fail('PROJECT_MATH_ADAPTER_DESCRIPTOR_REQUIRED');
  if (!SHA256.test(adapterSourceSha256 ?? '') || !validPin(evaluator) || !validPin(runner) || !validPin(environment)) {
    fail('PROJECT_MATH_EXECUTION_PINS_INVALID');
  }
  const required = ['simulation.initialize', 'simulation.advance', 'simulation.observe', 'simulation.reset'];
  const operationIds = new Set(adapter.operations.map(item => item.id));
  if (required.some(id => !operationIds.has(id))) fail('PROJECT_MATH_ADAPTER_PROTOCOL_INCOMPLETE');
  const deterministic = adapter.capabilities.find(item => item.id === 'simulation.deterministic_replay');
  if (!deterministic || deterministic.status !== 'supported') fail('PROJECT_MATH_DETERMINISM_NOT_DECLARED');
  if (!Number.isSafeInteger(roundsPerSeed) || roundsPerSeed < 1 || roundsPerSeed > 10000) fail('PROJECT_MATH_ROUND_BUDGET_INVALID');
  const seeds = validateSeeds(trainSeeds, holdoutSeeds, priorSeeds);
  const seedRows = [
    ...seeds.trainSeeds.map(seed => ({ seed, role: 'baseline' })),
    ...seeds.holdoutSeeds.map(seed => ({ seed, role: 'holdout' }))
  ];
  if (seedRows.length * roundsPerSeed > MAX_TOTAL_ROUNDS) fail('PROJECT_MATH_TOTAL_ROUND_BUDGET_EXCEEDED');
  const semantic = {
    schema: PROJECT_MATH_PLAN_SCHEMA, project: snapshot,
    adapter: { id: adapter.adapterId, version: adapter.version, sourceSha256: adapterSourceSha256 },
    evaluator: Object.freeze({ ...evaluator }), runner: Object.freeze({ ...runner }), environment: Object.freeze({ ...environment }), seedRows, roundsPerSeed,
    totalRoundBudget: seedRows.length * roundsPerSeed,
    deterministic: true, network: 'disabled', credentials: 'withheld',
    workspace: 'immutable_snapshot', execution: 'isolated_runner_required'
  };
  return Object.freeze({ ...semantic, seedRows: Object.freeze(seedRows.map(Object.freeze)),
    planDigest: sha256(canonicalJson(semantic)) });
}

function summarizeRounds(rounds) {
  const metrics = new Map();
  for (const round of rounds) for (const [key, value] of Object.entries(round.metrics)) {
    if (!metrics.has(key)) metrics.set(key, []);
    metrics.get(key).push(value);
  }
  return [...metrics].sort(([a], [b]) => a.localeCompare(b)).map(([key, values]) => ({
    key, samples: values.length, min: Math.min(...values), max: Math.max(...values),
    mean: values.reduce((sum, value) => sum + value, 0) / values.length
  }));
}

function validateRoundBatch(batch, seed, roundsPerSeed) {
  if (!isRecord(batch) || batch.seed !== seed || !Array.isArray(batch.rounds) || batch.rounds.length !== roundsPerSeed) {
    fail('PROJECT_MATH_ROUND_BATCH_INVALID');
  }
  const ids = new Set();
  const rounds = batch.rounds.map((round, index) => {
    if (!isRecord(round) || round.index !== index || typeof round.id !== 'string' || !round.id ||
        ids.has(round.id) || !SHA256.test(round.stateDigest ?? '') || !isRecord(round.metrics) ||
        Object.keys(round.metrics).length > 64 ||
        Object.keys(round.metrics).some(key => !/^[A-Za-z][A-Za-z0-9_.:-]{0,71}$/.test(key)) ||
        Object.values(round.metrics).some(value => typeof value !== 'number' || !Number.isFinite(value)) ||
        !Array.isArray(round.events) || round.events.length > 32 ||
        !round.events.every(event => typeof event === 'string' && event.length <= 120)) {
      fail('PROJECT_MATH_ROUND_OBSERVATION_INVALID');
    }
    ids.add(round.id);
    return Object.freeze({ index, id: round.id, stateDigest: round.stateDigest,
      metrics: Object.freeze({ ...round.metrics }), events: Object.freeze([...round.events]) });
  });
  const roundsDigest = sha256(canonicalJson(rounds));
  if (batch.roundsDigest !== roundsDigest) fail('PROJECT_MATH_ROUND_BATCH_DIGEST_MISMATCH');
  return Object.freeze({ seed, rounds: Object.freeze(rounds), roundsDigest });
}

function validateExecution(execution, plan) {
  if (!isRecord(execution) || execution.schema !== 'nyaninja/project-math-execution/v1' ||
      execution.status !== 'completed' || execution.executed !== true ||
      execution.planDigest !== plan.planDigest || execution.sourceDigest !== plan.project.manifestSha256 ||
      execution.adapterSourceSha256 !== plan.adapter.sourceSha256 ||
      execution.evaluator?.id !== plan.evaluator.id || execution.evaluator?.sha256 !== plan.evaluator.sha256 ||
      execution.runner?.id !== plan.runner.id || execution.runner?.sha256 !== plan.runner.sha256 ||
      execution.environment?.id !== plan.environment.id || execution.environment?.sha256 !== plan.environment.sha256 ||
      execution.sourceCommitSha !== plan.project.sourceCommitSha ||
      execution.workspaceRevision !== plan.project.revision ||
      !isRecord(execution.isolation) || execution.isolation.hostHidden !== true ||
      execution.isolation.workspaceReadOnly !== true || execution.isolation.networkBlocked !== true ||
      execution.isolation.credentialsWithheld !== true ||
      !Array.isArray(execution.batches) || execution.batches.length !== plan.seedRows.length) {
    fail('PROJECT_MATH_EXECUTION_RECEIPT_INVALID');
  }
  const batches = plan.seedRows.map(row => {
    const batch = execution.batches.find(item => item?.seed === row.seed);
    if (!batch || batch.role !== row.role) fail('PROJECT_MATH_EXECUTION_SEED_SET_MISMATCH');
    return Object.freeze({ ...validateRoundBatch(batch, row.seed, plan.roundsPerSeed), role: row.role });
  });
  const observationDigest = sha256(canonicalJson(batches));
  if (execution.observationDigest !== observationDigest) fail('PROJECT_MATH_OBSERVATION_DIGEST_MISMATCH');
  return { batches, observationDigest };
}

export async function runProjectMathLab({
  files, readFile, project, discoverAdapter, executeIsolated, evaluator,
  runner, environment, trainSeeds, holdoutSeeds, priorSeeds = [], roundsPerSeed,
  artifactDigest = null
} = {}) {
  if (!Array.isArray(files) || typeof readFile !== 'function' ||
      typeof discoverAdapter !== 'function' || typeof executeIsolated !== 'function' ||
      typeof evaluator?.evaluate !== 'function' || !validPin(evaluator) ||
      !validPin(runner) || !validPin(environment)) fail('PROJECT_MATH_LAB_DEPENDENCIES_REQUIRED');
  const snapshot = validateProjectSnapshot(project);
  if (artifactDigest !== null && !SHA256.test(artifactDigest ?? '')) fail('PROJECT_MATH_ARTIFACT_DIGEST_INVALID');
  const profile = await inspectProjectIntelligence({ files, readFile });
  if (profile.status !== 'inspected' || profile.inventory.manifestSha256 !== snapshot.manifestSha256 ||
      profile.inventory.truncated) fail('PROJECT_MATH_PROJECT_DISCOVERY_INCOMPLETE');
  const discovered = await discoverAdapter({ profile, files, readFile });
  if (!isRecord(discovered) || typeof discovered.source !== 'string' ||
      new TextEncoder().encode(discovered.source).byteLength > MAX_ADAPTER_SOURCE_BYTES ||
      sha256(discovered.source) !== discovered.sourceSha256) fail('PROJECT_MATH_ADAPTER_SOURCE_UNPINNED');
  const descriptor = validateAdapterContractDescriptor(discovered.contract);
  const plan = createProjectMathPlan({
    project: snapshot, adapter: descriptor, adapterSourceSha256: discovered.sourceSha256,
    evaluator, runner, environment, trainSeeds, holdoutSeeds, priorSeeds, roundsPerSeed
  });
  const execution = await executeIsolated({
    project: snapshot, files, adapterSource: discovered.source,
    adapterContract: discovered.contract, plan
  });
  const verified = validateExecution(execution, plan);
  const metricSummary = verified.batches.map(batch => ({
    seed: batch.seed, role: batch.role, roundsDigest: batch.roundsDigest,
    metrics: summarizeRounds(batch.rounds)
  }));
  const analysis = await evaluator.evaluate({ profile, adapter: descriptor, plan,
    batches: verified.batches, metricSummary });
  if (!isRecord(analysis) || !Array.isArray(analysis.findings) || analysis.findings.length > 32) {
    fail('PROJECT_MATH_EVALUATOR_RESULT_INVALID');
  }
  const identity = {
    artifactDigest: SHA256.test(artifactDigest ?? '') ? artifactDigest : null,
    sourceDigest: snapshot.manifestSha256, evaluatorDigest: evaluator.sha256,
    planDigest: plan.planDigest, sourceCommitSha: snapshot.sourceCommitSha,
    workspaceRevision: snapshot.revision
  };
  const observations = metricSummary.map(batch => {
    const measurements = Object.fromEntries(batch.metrics.map(metric => [metric.key + '.mean', metric.mean]));
    return {
      source: 'math_lab', kind: 'game_round_batch', status: 'passed',
      code: 'round_batch_' + batch.roundsDigest,
      summary: 'seed=' + batch.seed + '; role=' + batch.role + '; rounds=' + plan.roundsPerSeed,
      roundsDigest: batch.roundsDigest, seedDigest: sha256(batch.seed),
      sampleCount: plan.roundsPerSeed, measurements,
      measurementDigest: sha256(canonicalJson(measurements)),
      ...identity
    };
  });
  for (const finding of analysis.findings) observations.push({
    source: 'math_lab', kind: 'game_analysis_finding',
    status: finding?.status === 'passed' ? 'passed' : 'failed',
    code: clean(finding?.code),
    summary: typeof finding?.detail === 'string' ? finding.detail.slice(0, 240) : null,
    ...identity
  });
  if (!observations.length) fail('PROJECT_MATH_EVIDENCE_EMPTY');
  const evidenceGraph = buildRepairEvidenceGraph({ identity, observations });
  const reportBody = {
    schema: PROJECT_MATH_LAB_SCHEMA, status: 'completed',
    project: { profileDigest: profile.profileDigest, inventoryDigest: snapshot.manifestSha256,
      sourceCommitSha: snapshot.sourceCommitSha, workspaceRevision: snapshot.revision },
    adapter: { id: descriptor.adapterId, version: descriptor.version, sourceSha256: discovered.sourceSha256 },
    plan: { digest: plan.planDigest, baselineSeeds: trainSeeds.length, holdoutSeeds: holdoutSeeds.length,
      roundsPerSeed, totalRoundBudget: plan.totalRoundBudget },
    execution: { executed: true, observationDigest: verified.observationDigest, runner, environment, isolation: execution.isolation },
    metricSummary, findings: analysis.findings, evidenceGraph
  };
  const report = Object.freeze({ ...reportBody, reportDigest: sha256(canonicalJson(reportBody)) });
  return Object.freeze({
    status: 'completed', report, evidenceGraph,
    repairContext: Object.freeze({
      sourceDigest: identity.sourceDigest, evaluatorDigest: identity.evaluatorDigest,
      planDigest: identity.planDigest, sourceCommitSha: identity.sourceCommitSha,
      workspaceRevision: identity.workspaceRevision,
      ...(identity.artifactDigest ? { artifactDigest: identity.artifactDigest } : {}),
      observations: Object.freeze(observations),
      requireFreshHoldout: true,
      seedLedger: Object.freeze(plan.seedRows.map(row => row.seed))
    })
  });
}
