import { createHash } from 'node:crypto';
import { createWorldModel, verifyWorldModel } from './world-model.mjs';
import { simulateWorld } from './world-engine.mjs';
import { verifyWorldBreakPlan } from './world-breaker.mjs';

const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function aggregate(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const sum = values.reduce((total, value) => total + value, 0);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  return { mean: sum / values.length, min: sorted[0], median,
    max: sorted.at(-1), samples: values.length };
}

function withSeed(model, seed) {
  return createWorldModel({ id: model.id, seed, horizon: model.horizon,
    resources: model.resources, nodes: model.nodes, flows: model.flows });
}

/** Paired deterministic replications. Ranges are descriptive, not confidence intervals. */
export function replicateWorldComparison({
  baseline, candidate, breakPlan, seeds = null, replicationCount = 5, maxRuns = 1000
} = {}) {
  const compatible = verifyWorldModel(baseline) && verifyWorldModel(candidate) &&
    verifyWorldBreakPlan(breakPlan) && breakPlan.modelDigest === baseline.digest &&
    baseline.horizon === candidate.horizon &&
    baseline.resources.map(item => item.id + ':' + item.unit).join('|') ===
      candidate.resources.map(item => item.id + ':' + item.unit).join('|') &&
    baseline.nodes.map(item => item.id).sort().join('|') ===
      candidate.nodes.map(item => item.id).sort().join('|') &&
    baseline.flows.map(item => item.id).sort().join('|') ===
      candidate.flows.map(item => item.id).sort().join('|');
  if (!compatible) throw new Error('WORLDFORGE_REPLICATION_BREAK_PLAN_INVALID');
  const hasSeededVariability = model => model.nodes.some(node =>
    Object.entries(node.productionVolatility ?? {}).some(([id, value]) => value > 0 && (node.production?.[id] ?? 0) > 0) ||
    Object.entries(node.demandVolatility ?? {}).some(([id, value]) => value > 0 && (node.demand?.[id] ?? 0) > 0));
  if (!hasSeededVariability(baseline) && !hasSeededVariability(candidate)) {
    throw new Error('WORLDFORGE_REPLICATION_VARIABILITY_NOT_CONFIGURED');
  }
  if (!Number.isInteger(maxRuns) || maxRuns < 2 || maxRuns > 2000) {
    throw new Error('WORLDFORGE_REPLICATION_BUDGET_INVALID');
  }
  const scenarioSet = [{ id: 'no-change', events: [] }, ...breakPlan.scenarios];
  let selectedSeeds = seeds;
  if (selectedSeeds == null) {
    if (!Number.isInteger(replicationCount) || replicationCount < 2 || replicationCount > 32) {
      throw new Error('WORLDFORGE_REPLICATION_COUNT_INVALID');
    }
    selectedSeeds = Array.from({ length: replicationCount }, (_, index) =>
      (baseline.seed + index) >>> 0);
  }
  if (!Array.isArray(selectedSeeds) || selectedSeeds.length < 2 || selectedSeeds.length > 32 ||
      selectedSeeds.some(seed => !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) ||
      new Set(selectedSeeds).size !== selectedSeeds.length ||
      selectedSeeds.length * scenarioSet.length * 2 > maxRuns) {
    throw new Error('WORLDFORGE_REPLICATION_SEEDS_INVALID');
  }
  const runs = [];
  for (const seed of selectedSeeds) {
    const baselineAtSeed = withSeed(baseline, seed);
    const candidateAtSeed = withSeed(candidate, seed);
    for (const scenario of scenarioSet) {
      const before = simulateWorld({ model: baselineAtSeed, scenario });
      const after = simulateWorld({ model: candidateAtSeed, scenario });
      runs.push({ seed, scenarioId: scenario.id,
        baseline: before.metrics, candidate: after.metrics,
        unmetDemandDelta: before.metrics.unmetDemand - after.metrics.unmetDemand,
        spillDelta: before.metrics.spill - after.metrics.spill,
        lossDelta: before.metrics.losses - after.metrics.losses,
        baselineRunDigest: before.digest, candidateRunDigest: after.digest });
    }
  }
  const scenarioRows = scenarioSet.map(scenario => {
    const group = runs.filter(run => run.scenarioId === scenario.id);
    const metrics = ['unmetDemand', 'spill', 'losses'];
    return { scenarioId: scenario.id, seedCount: selectedSeeds.length,
      baseline: Object.fromEntries(metrics.map(metric => [metric,
        aggregate(group.map(row => row.baseline[metric]))])),
      candidate: Object.fromEntries(metrics.map(metric => [metric,
        aggregate(group.map(row => row.candidate[metric]))])),
      deltas: Object.fromEntries([['unmetDemand', 'unmetDemandDelta'],
        ['spill', 'spillDelta'], ['losses', 'lossDelta']].map(([metric, key]) =>
        [metric, aggregate(group.map(row => row[key]))])),
      candidateBetterUnmetDemandSeeds: group.filter(row => row.unmetDemandDelta > 0).length,
      candidateWorseUnmetDemandSeeds: group.filter(row => row.unmetDemandDelta < 0).length };
  });
  const payload = { schema: 'nyaninja/worldforge-replication/v1',
    baselineDigest: baseline.digest, candidateDigest: candidate.digest,
    breakPlanDigest: breakPlan.digest, seeds: [...selectedSeeds], runCount: runs.length * 2,
    scenarioRows, runEvidence: runs.map(({ seed, scenarioId, baselineRunDigest, candidateRunDigest }) =>
      ({ seed, scenarioId, baselineRunDigest, candidateRunDigest })),
    evidence: { sameSeedsPairedAcrossWorlds: true, sameScenariosPairedAcrossWorlds: true,
      repeatedSeedSensitivity: true, seededVariabilityConfigured: true, descriptiveRangesOnly: true, confidenceIntervalsClaimed: false,
      statisticalSignificanceClaimed: false, simulationOnly: true, realWorldValidated: false },
    authority: { candidateAccepted: false, candidatePromoted: false,
      productionMutation: false, executionAuthority: 'none' } };
  return Object.freeze({ ...payload, digest: sha(payload) });
}

export function verifyWorldReplication(result) {
  const validHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  if (!result || result.schema !== 'nyaninja/worldforge-replication/v1' ||
      !validHash(result.baselineDigest) || !validHash(result.candidateDigest) ||
      !validHash(result.breakPlanDigest) || !validHash(result.digest) ||
      !Array.isArray(result.seeds) || result.seeds.length < 2 || result.seeds.length > 32 ||
      result.seeds.some(seed => !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) ||
      new Set(result.seeds).size !== result.seeds.length ||
      !Array.isArray(result.scenarioRows) || result.scenarioRows.length < 1 || result.scenarioRows.length > 51 ||
      !Array.isArray(result.runEvidence) ||
      result.runCount !== result.seeds.length * result.scenarioRows.length * 2 ||
      result.runEvidence.length !== result.seeds.length * result.scenarioRows.length ||
      result.runEvidence.some(run => !result.seeds.includes(run.seed) ||
        !result.scenarioRows.some(row => row.scenarioId === run.scenarioId) ||
        !validHash(run.baselineRunDigest) || !validHash(run.candidateRunDigest)) ||
      new Set(result.runEvidence.map(run => run.seed + ':' + run.scenarioId)).size !== result.runEvidence.length ||
      result.scenarioRows.some(row => typeof row.scenarioId !== 'string' ||
        row.seedCount !== result.seeds.length ||
        !Number.isInteger(row.candidateBetterUnmetDemandSeeds) ||
        !Number.isInteger(row.candidateWorseUnmetDemandSeeds) ||
        row.candidateBetterUnmetDemandSeeds < 0 || row.candidateWorseUnmetDemandSeeds < 0 ||
        row.candidateBetterUnmetDemandSeeds > result.seeds.length ||
        row.candidateWorseUnmetDemandSeeds > result.seeds.length ||
        ['baseline', 'candidate'].some(arm => ['unmetDemand', 'spill', 'losses'].some(metric => {
          const value = row[arm]?.[metric];
          return !value || !['mean', 'min', 'median', 'max'].every(key => Number.isFinite(value[key])) ||
            value.samples !== result.seeds.length;
        })) ||
        !row.deltas || !['unmetDemand', 'spill', 'losses'].every(metric => {
          const value = row.deltas[metric];
          return value && ['mean', 'min', 'median', 'max'].every(key => Number.isFinite(value[key])) &&
            value.samples === result.seeds.length;
        })) ||
      result.evidence?.sameSeedsPairedAcrossWorlds !== true ||
      result.evidence?.sameScenariosPairedAcrossWorlds !== true ||
      result.evidence?.seededVariabilityConfigured !== true ||
      result.evidence?.descriptiveRangesOnly !== true ||
      result.evidence?.confidenceIntervalsClaimed !== false ||
      result.evidence?.statisticalSignificanceClaimed !== false ||
      result.evidence?.simulationOnly !== true || result.evidence?.realWorldValidated !== false ||
      result.authority?.candidateAccepted !== false ||
      result.authority?.candidatePromoted !== false ||
      result.authority?.productionMutation !== false ||
      result.authority?.executionAuthority !== 'none') return false;
  const { digest, journalReceipt: _journalReceipt, ...payload } = result;
  return digest === sha(payload);
}
