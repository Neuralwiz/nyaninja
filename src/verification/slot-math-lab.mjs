import { createHash } from 'node:crypto';
/**
 * Slot Math Lab — adapter contract and deterministic observation analysis.
 *
 * This module validates metadata and summarizes already-produced round observations.
 * It deliberately does not load or execute project code, implement a slot RNG, or
 * certify theoretical RTP. Untrusted project execution belongs in the isolated
 * sandbox runner, which is a separate capability and is not implemented here.
 */

export const SLOT_MATH_ADAPTER_SCHEMA = 'nyaninja/slot-math-adapter/v1';
export const SLOT_SIMULATION_REPORT_SCHEMA = 'nyaninja/slot-simulation-report/v1';

const fail = code => { throw new Error(code); };
const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const nonEmpty = value => typeof value === 'string' && value.trim().length > 0;
const finite = value => typeof value === 'number' && Number.isFinite(value);
const integer = value => Number.isSafeInteger(value);
const COMMIT = /^[a-f0-9]{40,64}$/i;
const sha256 = value => createHash('sha256').update(value, 'utf8').digest('hex');

function requireString(value, code) {
  if (!nonEmpty(value)) fail(code);
  return value.trim();
}

/**
 * Adapter descriptors are declarative. Entrypoints are identifiers for a
 * sandbox-side resolver, never import paths to be dynamically imported here.
 */
export function validateSlotMathAdapter(input) {
  if (!isRecord(input)) fail('SLOT_MATH_ADAPTER_INVALID');
  if (input.schema !== SLOT_MATH_ADAPTER_SCHEMA) fail('SLOT_MATH_ADAPTER_SCHEMA_UNSUPPORTED');

  const id = requireString(input.id, 'SLOT_MATH_ADAPTER_ID_REQUIRED');
  const version = requireString(input.version, 'SLOT_MATH_ADAPTER_VERSION_REQUIRED');
  const architecture = requireString(input.architecture, 'SLOT_MATH_ADAPTER_ARCHITECTURE_REQUIRED');
  const source = input.source;
  const round = input.round;
  const money = input.money;
  const game = input.game;

  if (!isRecord(source) || !/^[a-f0-9]{40,64}$/i.test(source.commit ?? '') ||
      !/^[a-f0-9]{64}$/i.test(source.digest ?? '')) fail('SLOT_MATH_ADAPTER_SOURCE_IDENTITY_INVALID');
  if (!isRecord(round)) fail('SLOT_MATH_ADAPTER_ROUND_DESCRIPTOR_REQUIRED');
  const roundEntrypoint = requireString(round.entrypoint, 'SLOT_MATH_ADAPTER_ENTRYPOINT_REQUIRED');
  const rng = requireString(round.rng, 'SLOT_MATH_ADAPTER_RNG_REQUIRED');
  if (round.seedable !== true) fail('SLOT_MATH_ADAPTER_DETERMINISTIC_SEED_REQUIRED');
  if (!isRecord(money) || !nonEmpty(money.currency) ||
      !integer(money.minorUnitsPerMajor) || money.minorUnitsPerMajor < 1 ||
      !nonEmpty(money.stakeUnit) || !nonEmpty(money.payoutUnit)) {
    fail('SLOT_MATH_ADAPTER_MONEY_CONTRACT_INVALID');
  }
  if (!isRecord(game) || !Array.isArray(game.modes) || !game.modes.length ||
      game.modes.some(mode => !nonEmpty(mode))) fail('SLOT_MATH_ADAPTER_GAME_MODES_REQUIRED');

  const theoreticalRtp = game.theoreticalRtp;
  if (theoreticalRtp !== undefined && (!finite(theoreticalRtp) || theoreticalRtp < 0 || theoreticalRtp > 1)) {
    fail('SLOT_MATH_ADAPTER_THEORETICAL_RTP_INVALID');
  }
  const maxPayoutMultiple = game.maxPayoutMultiple;
  if (maxPayoutMultiple !== undefined && (!finite(maxPayoutMultiple) || maxPayoutMultiple <= 0)) {
    fail('SLOT_MATH_ADAPTER_MAX_PAYOUT_INVALID');
  }

  return Object.freeze({
    schema: SLOT_MATH_ADAPTER_SCHEMA,
    id, version, architecture,
    source: Object.freeze({ commit: source.commit.toLowerCase(), digest: source.digest.toLowerCase() }),
    round: Object.freeze({ entrypoint: roundEntrypoint, rng, seedable: true }),
    money: Object.freeze({
      currency: money.currency.trim(),
      minorUnitsPerMajor: money.minorUnitsPerMajor,
      stakeUnit: money.stakeUnit.trim(),
      payoutUnit: money.payoutUnit.trim()
    }),
    game: Object.freeze({
      modes: Object.freeze([...new Set(game.modes.map(mode => mode.trim()))]),
      ...(theoreticalRtp === undefined ? {} : { theoreticalRtp }),
      ...(maxPayoutMultiple === undefined ? {} : { maxPayoutMultiple })
    })
  });
}

/** Build an explicit, replayable simulation request; no implicit/random seed. */
export function createSlotSimulationPlan({ adapter, mode, seeds, roundsPerSeed, sourceDigest }) {
  const descriptor = validateSlotMathAdapter(adapter);
  if (!descriptor.game.modes.includes(mode)) fail('SLOT_MATH_MODE_UNSUPPORTED');
  if (!Array.isArray(seeds) || !seeds.length || seeds.some(seed => !nonEmpty(seed))) {
    fail('SLOT_MATH_SEEDS_REQUIRED');
  }
  if (new Set(seeds).size !== seeds.length) fail('SLOT_MATH_SEEDS_MUST_BE_UNIQUE');
  if (!integer(roundsPerSeed) || roundsPerSeed < 1 || roundsPerSeed > 10_000_000) {
    fail('SLOT_MATH_ROUND_BUDGET_INVALID');
  }
  if (sourceDigest !== descriptor.source.digest) fail('SLOT_MATH_SOURCE_DIGEST_MISMATCH');
  const semantic = {
    schema: 'nyaninja/slot-simulation-plan/v1',
    adapter: { id: descriptor.id, version: descriptor.version },
    source: descriptor.source,
    mode,
    seeds: [...seeds],
    roundsPerSeed,
    totalRoundBudget: seeds.length * roundsPerSeed,
    deterministic: true,
    network: 'disabled',
    sourceSnapshot: 'read_only',
    execution: 'sandbox_required'
  };
  return Object.freeze({
    ...semantic,
    adapter: Object.freeze(semantic.adapter),
    seeds: Object.freeze(semantic.seeds),
    planDigest: sha256(JSON.stringify(semantic))
  });
}

function mean(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
function sampleVariance(values, average) {
  if (values.length < 2) return null;
  return values.reduce((sum, value) => sum + (value - average) ** 2, 0) / (values.length - 1);
}

/**
 * Summarize immutable observations emitted by a trusted harness.
 * Monetary fields are integer minor units. CI is reported only for fixed-stake
 * samples; this avoids presenting a misleading interval for mixed stake sizes.
 */
export function summarizeSlotSimulation({ adapter, plan, rounds } = {}) {
  const descriptor = validateSlotMathAdapter(adapter);
  if (!isRecord(plan) || plan.schema !== 'nyaninja/slot-simulation-plan/v1' ||
      plan.adapter?.id !== descriptor.id || plan.adapter?.version !== descriptor.version ||
      plan.source?.commit !== descriptor.source.commit || plan.source?.digest !== descriptor.source.digest) {
    fail('SLOT_MATH_PLAN_ADAPTER_MISMATCH');
  }
  if (!descriptor.game.modes.includes(plan.mode) ||
      !Array.isArray(plan.seeds) || !plan.seeds.length ||
      plan.seeds.some(seed => !nonEmpty(seed)) ||
      new Set(plan.seeds).size !== plan.seeds.length ||
      !integer(plan.roundsPerSeed) || plan.roundsPerSeed < 1 ||
      plan.totalRoundBudget !== plan.seeds.length * plan.roundsPerSeed ||
      plan.deterministic !== true || plan.network !== 'disabled' ||
      plan.sourceSnapshot !== 'read_only' || plan.execution !== 'sandbox_required' ||
      plan.planDigest !== sha256(JSON.stringify({
        schema: plan.schema,
        adapter: plan.adapter,
        source: plan.source,
        mode: plan.mode,
        seeds: plan.seeds,
        roundsPerSeed: plan.roundsPerSeed,
        totalRoundBudget: plan.totalRoundBudget,
        deterministic: plan.deterministic,
        network: plan.network,
        sourceSnapshot: plan.sourceSnapshot,
        execution: plan.execution
      }))) {
    fail('SLOT_MATH_PLAN_INVALID');
  }
  if (!Array.isArray(rounds) || !rounds.length) fail('SLOT_MATH_ROUNDS_REQUIRED');
  if (rounds.length > plan.totalRoundBudget) fail('SLOT_MATH_ROUND_BUDGET_EXCEEDED');

  const ids = new Set();
  const returns = [];
  let totalWagerMinor = 0;
  let totalPayoutMinor = 0;
  let hits = 0;
  let featureTriggers = 0;
  let maxPayoutMultiple = 0;
  let fixedStakeMinor = null;

  for (const round of rounds) {
    if (!isRecord(round) || !nonEmpty(round.id) || ids.has(round.id)) fail('SLOT_MATH_ROUND_ID_INVALID_OR_DUPLICATE');
    ids.add(round.id);
    if (!integer(round.wagerMinor) || round.wagerMinor <= 0 ||
        !integer(round.payoutMinor) || round.payoutMinor < 0 ||
        typeof round.featureTriggered !== 'boolean') fail('SLOT_MATH_ROUND_OBSERVATION_INVALID');
    if (round.payoutMinor > Number.MAX_SAFE_INTEGER - totalPayoutMinor ||
        round.wagerMinor > Number.MAX_SAFE_INTEGER - totalWagerMinor) fail('SLOT_MATH_TOTAL_OVERFLOW');

    totalWagerMinor += round.wagerMinor;
    totalPayoutMinor += round.payoutMinor;
    if (round.payoutMinor > 0) hits++;
    if (round.featureTriggered) featureTriggers++;
    maxPayoutMultiple = Math.max(maxPayoutMultiple, round.payoutMinor / round.wagerMinor);
    returns.push(round.payoutMinor / round.wagerMinor);
    if (fixedStakeMinor === null) fixedStakeMinor = round.wagerMinor;
    else if (fixedStakeMinor !== round.wagerMinor) fixedStakeMinor = false;
  }

  const observedRtp = totalPayoutMinor / totalWagerMinor;
  const averageReturn = mean(returns);
  const variance = sampleVariance(returns, averageReturn);
  const returnStdDev = variance === null ? null : Math.sqrt(variance);
  let confidence95 = null;
  if (fixedStakeMinor !== false && variance !== null) {
    const margin = 1.96 * Math.sqrt(variance / returns.length);
    confidence95 = {
      method: 'normal_approximation_fixed_stake',
      lower: Math.max(0, averageReturn - margin),
      upper: averageReturn + margin,
      confidenceLevel: 0.95
    };
  }

  return Object.freeze({
    schema: SLOT_SIMULATION_REPORT_SCHEMA,
    status: 'observations_summarized',
    certification: 'none',
    adapter: Object.freeze({ id: descriptor.id, version: descriptor.version, architecture: descriptor.architecture }),
    source: descriptor.source,
    plan: Object.freeze({
      digest: plan.planDigest,
      mode: plan.mode,
      seedCount: plan.seeds.length,
      roundsPerSeed: plan.roundsPerSeed,
      totalRoundBudget: plan.totalRoundBudget
    }),
    mode: plan.mode,
    sampleCount: rounds.length,
    totalWagerMinor,
    totalPayoutMinor,
    observedRtp,
    hitFrequency: hits / rounds.length,
    featureTriggerFrequency: featureTriggers / rounds.length,
    maxPayoutMultipleObserved: maxPayoutMultiple,
    returnStdDev,
    confidence95,
    confidenceNote: confidence95
      ? 'Approximate sampling interval for fixed-stake per-round returns; not a theoretical proof or regulatory certification.'
      : 'Not reported: variable stake sizes or fewer than two observations.',
    theoreticalComparison: descriptor.game.theoreticalRtp === undefined
      ? null
      : { declaredRtp: descriptor.game.theoreticalRtp, observedDifference: observedRtp - descriptor.game.theoreticalRtp }
  });
}


/**
 * Convert a completed simulation report into portable repair evidence.
 * The caller supplies the built artifact/evaluator/workspace identity when available;
 * source and plan identity always come from the report itself.
 */
export function createRepairEvidenceFromSimulationReport({
  report, findings = report?.findings?.issues ?? [], artifactDigest = null, evaluatorDigest = null, workspaceRevision = null
} = {}) {
  if (!isRecord(report) || report.schema !== SLOT_SIMULATION_REPORT_SCHEMA ||
      !isRecord(report.source) || !COMMIT.test(report.source.commit ?? '') ||
      !/^[a-f0-9]{64}$/i.test(report.source.digest ?? '') ||
      !isRecord(report.plan) || !/^[a-f0-9]{64}$/i.test(report.plan.digest ?? '') ||
      !Array.isArray(findings)) {
    fail('SLOT_MATH_REPORT_EVIDENCE_INVALID');
  }
  if (artifactDigest !== null && !/^[a-f0-9]{64}$/i.test(artifactDigest)) fail('SLOT_MATH_ARTIFACT_DIGEST_INVALID');
  if (evaluatorDigest !== null && !/^[a-f0-9]{64}$/i.test(evaluatorDigest)) fail('SLOT_MATH_EVALUATOR_DIGEST_INVALID');
  if (workspaceRevision !== null && (!integer(workspaceRevision) || workspaceRevision < 0)) {
    fail('SLOT_MATH_WORKSPACE_REVISION_INVALID');
  }
  const identity = Object.freeze({
    artifactDigest: artifactDigest?.toLowerCase() ?? null,
    sourceDigest: report.source.digest.toLowerCase(),
    evaluatorDigest: evaluatorDigest?.toLowerCase() ?? null,
    planDigest: report.plan.digest.toLowerCase(),
    sourceCommitSha: report.source.commit.toLowerCase(),
    workspaceRevision
  });
  const issues = findings;
  const findingsToEmit = issues.length ? issues : [{ code: 'SIMULATION_FINDINGS_CLEAR', detail: 'No simulation findings were reported.' }];
  const observations = findingsToEmit.map(issue => Object.freeze({
    source: 'math_lab',
    kind: 'simulation_finding',
    status: issues.length ? 'failed' : 'passed',
    code: cleanEvidenceToken(issue?.code) ?? 'SIMULATION_FINDING_UNSPECIFIED',
    summary: typeof issue?.detail === 'string' ? issue.detail.slice(0, 240) : null,
    ...identity
  }));
  return Object.freeze({ identity, observations: Object.freeze(observations) });
}

function cleanEvidenceToken(value) {
  return typeof value === 'string'
    ? value.trim().toLowerCase().replace(/[^a-z0-9_.:/-]+/g, '_').slice(0, 160) || null
    : null;
}
