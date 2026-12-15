import { createHash } from 'node:crypto';
import { simulateWorld } from './world-engine.mjs';
import { verifyWorldModel } from './world-model.mjs';
import { verifyWorldBreakPlan } from './world-breaker.mjs';

const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Same stress scenarios, same horizon; simulation evidence only. */
export function compareWorlds({ baseline, candidate, breakPlan } = {}) {
  if (!verifyWorldModel(baseline) || !verifyWorldModel(candidate) ||
      !verifyWorldBreakPlan(breakPlan) || breakPlan.modelDigest !== baseline.digest ||
      baseline.horizon !== candidate.horizon ||
      baseline.resources.map(item => item.id + ':' + item.unit).join('|') !==
        candidate.resources.map(item => item.id + ':' + item.unit).join('|') ||
      baseline.nodes.map(item => item.id).sort().join('|') !== candidate.nodes.map(item => item.id).sort().join('|') ||
      baseline.flows.map(item => item.id).sort().join('|') !== candidate.flows.map(item => item.id).sort().join('|')) {
    throw new Error('WORLDFORGE_COMPARISON_INPUT_INVALID');
  }
  const scenarios = [{ id: 'no-change', events: [] }, ...breakPlan.scenarios];
  const rows = scenarios.map(scenario => {
    const before = simulateWorld({ model: baseline, scenario });
    const after = simulateWorld({ model: candidate, scenario });
    return { scenarioId: scenario.id,
      baseline: before.metrics, candidate: after.metrics,
      unmetDemandDelta: before.metrics.unmetDemand - after.metrics.unmetDemand,
      spillDelta: before.metrics.spill - after.metrics.spill,
      lossDelta: before.metrics.losses - after.metrics.losses,
      baselineRunDigest: before.digest, candidateRunDigest: after.digest };
  });
  const payload = { schema: 'nyaninja/worldforge-comparison/v1',
    baselineDigest: baseline.digest, candidateDigest: candidate.digest,
    breakPlanDigest: breakPlan.digest, rows,
    summary: { scenarioCount: rows.length,
      candidateImprovedUnmetDemand: rows.filter(row => row.unmetDemandDelta > 0).length,
      candidateWorsenedUnmetDemand: rows.filter(row => row.unmetDemandDelta < 0).length,
      candidateImprovedLosses: rows.filter(row => row.lossDelta > 0).length,
      candidateWorsenedLosses: rows.filter(row => row.lossDelta < 0).length },
    evidence: { sameScenarioSet: true, includesNoChangeBaseline: true,
      holdoutUnseenIndependentlyProven: false, simulationOnly: true,
      realWorldValidated: false, hashesProveIntegrityNotAuthenticity: true },
    authority: { candidateAccepted: false, candidatePromoted: false,
      productionChanged: false, executionAuthority: 'none' } };
  return Object.freeze({ ...payload, digest: sha(payload) });
}

export function createWorldTransferHypothesis({ sourceComparison, sourceWorldDigest,
  targetWorldDigest, principle, expectedEffect } = {}) {
  const HASH = /^[a-f0-9]{64}$/;
  if (!sourceComparison || sourceComparison.schema !== 'nyaninja/worldforge-comparison/v1' ||
      !HASH.test(sourceComparison.digest ?? '') || !HASH.test(sourceWorldDigest ?? '') ||
      !HASH.test(targetWorldDigest ?? '') || typeof principle !== 'string' ||
      !principle.trim() || principle.length > 1000 || typeof expectedEffect !== 'string' ||
      !expectedEffect.trim() || expectedEffect.length > 1000) {
    throw new Error('WORLDFORGE_TRANSFER_INPUT_INVALID');
  }
  const payload = { schema: 'nyaninja/worldforge-transfer-hypothesis/v1',
    sourceComparisonDigest: sourceComparison.digest, sourceWorldDigest, targetWorldDigest,
    principle: principle.trim(), expectedEffect: expectedEffect.trim(),
    status: 'hypothesis_requires_target_world_test',
    evidence: { sourceEvidenceDoesNotProveTargetTransfer: true, targetRetestRequired: true },
    authority: { targetWorldChanged: false, permissionsTransferred: false, executionAuthority: 'none' } };
  return Object.freeze({ ...payload, digest: sha(payload) });
}
