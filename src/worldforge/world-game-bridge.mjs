import { createHash } from 'node:crypto';
import { verifyWorldModel } from './world-model.mjs';
import { verifyWorldComparison } from './world-comparison.mjs';

const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,79}$/;

function metricRows(run) {
  const metrics = run?.metrics;
  if (!metrics || typeof metrics !== 'object') throw new Error('WORLDFORGE_GAME_RUN_METRICS_REQUIRED');
  return Object.entries(metrics).filter(([, value]) => Number.isFinite(value))
    .sort(([a], [b]) => a.localeCompare(b)).map(([id, value]) => ({ id, value }));
}

/**
 * Turn a verified WorldForge simulation into a data-driven game-generation brief.
 * It describes a playable projection of the simulated system; it does not generate
 * source code, assets, or claim that a game has been built or tested.
 */
export function createWorldGameBrief({ model, simulation, comparison = null } = {}) {
  const { digest: simulationDigest, journalReceipt: _simulationReceipt, ...simulationPayload } = simulation ?? {};
  if (!verifyWorldModel(model) || simulation?.modelDigest !== model.digest ||
      !HASH.test(simulationDigest ?? '') || sha(simulationPayload) !== simulationDigest ||
      !Array.isArray(simulation?.ledger) || simulation.ledger.length !== simulation.ticksCompleted ||
      !Number.isInteger(simulation.ticksCompleted) || simulation.ticksCompleted < 1 ||
      simulation.ticksCompleted > model.horizon || simulation.evidence?.perResourceConservationChecked !== true) {
    throw new Error('WORLDFORGE_GAME_BRIEF_SOURCE_INVALID');
  }
  if (comparison && (!verifyWorldComparison(comparison) ||
      comparison.baselineDigest !== model.digest && comparison.candidateDigest !== model.digest)) {
    throw new Error('WORLDFORGE_GAME_BRIEF_COMPARISON_INVALID');
  }
  const resourceIds = model.resources.map(item => item.id);
  const worldNodes = model.nodes.map(node => ({
    id: node.id,
    resources: resourceIds.map(resourceId => ({
      id: resourceId,
      initialStock: node.stocks[resourceId] ?? 0,
      productionPerTick: node.production[resourceId] ?? 0,
      demandPerTick: node.demand[resourceId] ?? 0,
      capacity: node.capacity[resourceId] ?? null
    }))
  }));
  const resourceFlows = model.flows.map(flow => ({
    id: flow.id, from: flow.from, to: flow.to, resource: flow.resource,
    rate: flow.rate, efficiency: flow.efficiency
  }));
  const observedMetrics = metricRows(simulation);
  const gameplayObjectives = [
    { id: 'maintain-system-balance', objective: 'Keep every resource ledger balanced at every simulation tick.', source: 'world-conservation-invariant' },
    { id: 'meet-demand', objective: 'Reduce unmet demand without hiding shortages or violating capacity.', source: 'simulation-metrics' },
    { id: 'recover-from-disruption', objective: 'Restore stable resource delivery after a disruption.', source: 'scenario-and-tick-ledger' },
    { id: 'make-tradeoffs-visible', objective: 'Expose the consequences of player decisions on connected nodes and resources.', source: 'world-topology' }
  ];
  const assetRequests = [
    ...model.resources.map(resource => ({ assetId: 'resource-' + resource.id,
      kind: 'icon', semanticRole: 'resource_indicator', sourceResourceId: resource.id })),
    ...model.nodes.map(node => ({ assetId: 'node-' + node.id,
      kind: 'environment', semanticRole: 'world_node_visualization', sourceNodeId: node.id })),
    ...model.flows.map(flow => ({ assetId: 'flow-' + flow.id,
      kind: 'vfx', semanticRole: 'resource_transfer_visualization', sourceFlowId: flow.id }))
  ];
  const payload = {
    schema: 'nyaninja/worldforge-game-brief/v1',
    world: { id: model.id, digest: model.digest, seed: model.seed, horizon: model.horizon,
      resources: model.resources, nodes: worldNodes, flows: resourceFlows },
    simulation: { digest: simulation.digest, ticksCompleted: simulation.ticksCompleted,
      metrics: observedMetrics, conservationChecked: simulation.evidence?.perResourceConservationChecked === true,
      simulationOnly: true, realWorldValidated: false },
    comparison: comparison ? { digest: comparison.digest,
      baselineDigest: comparison.baselineDigest, candidateDigest: comparison.candidateDigest } : null,
    gameDesign: {
      genre: 'model_derived_not_preselected',
      coreLoop: ['observe_world_state', 'choose_intervention', 'advance_world', 'inspect_consequences', 'adapt_strategy'],
      gameplayObjectives,
      playerAgency: 'Player choices are translated into bounded, typed simulation inputs; no arbitrary code or external effects.',
      failStates: ['resource_shortage', 'capacity_overflow_prevented', 'network_fragmentation', 'unstable_recovery'],
      successStates: ['balanced_resources', 'demand_met', 'recovery_within_budget', 'resilient_tradeoffs']
    },
    assetRequests,
    buildContract: {
      sourceOfTruth: 'world-model-and-simulation',
      assetManifestRequired: true, artBibleRequired: true,
      generatedAssetsMustBindToWorldIds: true,
      browserPlaytestRequired: true, realityEvidenceRequired: true,
      buildArtifactDigestRequired: true, sourceRevisionRequired: true
    },
    realityLoop: {
      requiredChecks: ['build_artifact_identity', 'asset_manifest_integrity', 'browser_load',
        'input_response', 'state_transition', 'resource_feedback', 'failure_and_recovery',
        'visual_capture', 'regression_replay'],
      evidenceTypes: ['build_receipt', 'asset_manifest', 'browser_observation',
        'runtime_capture', 'playtest_result', 'regression_replay'],
      simulatedEvidenceCannotSatisfyRuntimeChecks: true,
      unknownAndNotRunAreNotPass: true
    },
    authority: { sourceWorldMutated: false, projectFilesWritten: false,
      assetsGenerated: false, gameBuilt: false, browserExecuted: false,
      candidatePromoted: false, executionAuthority: 'none' }
  };
  return Object.freeze({ ...payload, digest: sha(payload) });
}

export function verifyWorldGameBrief(brief) {
  if (!brief || brief.schema !== 'nyaninja/worldforge-game-brief/v1' ||
      !HASH.test(brief.digest ?? '') || !HASH.test(brief.world?.digest ?? '') ||
      !HASH.test(brief.simulation?.digest ?? '') ||
      !Array.isArray(brief.world?.resources) || !Array.isArray(brief.world?.nodes) ||
      !Array.isArray(brief.world?.flows) || !Array.isArray(brief.assetRequests) ||
      !Array.isArray(brief.gameDesign?.gameplayObjectives) ||
      brief.simulation?.simulationOnly !== true ||
      brief.simulation?.realWorldValidated !== false ||
      brief.authority?.executionAuthority !== 'none' ||
      brief.authority?.assetsGenerated !== false ||
      brief.realityLoop?.simulatedEvidenceCannotSatisfyRuntimeChecks !== true ||
      brief.realityLoop?.unknownAndNotRunAreNotPass !== true) return false;
  const { digest, journalReceipt: _journalReceipt, ...payload } = brief;
  return sha(payload) === digest;
}

export function validateWorldGameRealityObservation(input = {}) {
  const validDigest = value => typeof value === 'string' && HASH.test(value);
  if (!validDigest(input.briefDigest) || !validDigest(input.buildArtifactDigest) ||
      !validDigest(input.assetManifestDigest) ||
      !['observed', 'failed', 'not_run', 'unknown'].includes(input.status) ||
      !Array.isArray(input.checks) || input.checks.length < 1 || input.checks.length > 32) {
    throw new Error('WORLDFORGE_GAME_REALITY_OBSERVATION_INVALID');
  }
  const ids = new Set();
  const checks = input.checks.map(check => {
    if (!check || !ID.test(check.id ?? '') ||
        !['observed', 'failed', 'not_run', 'unknown'].includes(check.status) ||
        typeof check.evidenceRef !== 'string' || !check.evidenceRef.trim() || check.evidenceRef.length > 240 ||
        (check.evidenceDigest != null && !validDigest(check.evidenceDigest)) || ids.has(check.id)) {
      throw new Error('WORLDFORGE_GAME_REALITY_CHECK_INVALID');
    }
    ids.add(check.id);
    return { id: check.id, status: check.status, evidenceRef: check.evidenceRef,
      evidenceDigest: check.evidenceDigest ?? null };
  });
  const derivedStatus = checks.some(item => item.status === 'failed') ? 'failed' :
    checks.every(item => item.status === 'observed') ? 'observed' :
      checks.some(item => item.status === 'unknown') ? 'unknown' : 'not_run';
  if (input.status !== derivedStatus) throw new Error('WORLDFORGE_GAME_REALITY_STATUS_MISMATCH');
  const payload = { schema: 'nyaninja/worldforge-game-reality/v1',
    briefDigest: input.briefDigest, buildArtifactDigest: input.buildArtifactDigest,
    assetManifestDigest: input.assetManifestDigest, status: derivedStatus, checks,
    evidenceBoundary: { callerReported: true, independentlyVerified: false,
      simulationEvidenceCountedAsRuntime: false, productionPromotion: false },
    authority: { worldMutated: false, candidatePromoted: false, executionAuthority: 'none' } };
  return Object.freeze({ ...payload, digest: sha(payload) });
}

export function verifyWorldGameRealityObservation(observation) {
  if (!observation || observation.schema !== 'nyaninja/worldforge-game-reality/v1' ||
      observation.evidenceBoundary?.callerReported !== true ||
      observation.evidenceBoundary?.independentlyVerified !== false ||
      observation.authority?.candidatePromoted !== false ||
      observation.authority?.executionAuthority !== 'none') return false;
  try {
    return validateWorldGameRealityObservation(observation).digest === observation.digest;
  } catch {
    return false;
  }
}
