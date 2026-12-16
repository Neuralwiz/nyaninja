import { createHash } from 'node:crypto';
import { verifyWorldModel } from './world-model.mjs';
import { verifyWorldComparison } from './world-comparison.mjs';
import { GAME_ASSET_SET_INPUT_SCHEMA } from '../core/game-asset-set.mjs';
import { validateToolArguments } from '../core/tool-registry.mjs';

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
  const slug = value => String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'item';
  const gameplayObjectives = [
    { id: 'preserve-world-balance',
      objective: 'Keep each resource ledger balanced at every tick; no player action may create or destroy resources outside modeled production, consumption and losses.',
      source: 'world-conservation-invariant' },
    ...model.resources.filter(resource => model.nodes.some(node => (node.demand[resource.id] ?? 0) > 0))
      .map(resource => ({ id: 'supply-' + slug(resource.id),
        objective: 'Maintain reliable ' + resource.id + ' (' + resource.unit +
          ') delivery to consuming nodes without exceeding their modeled capacity.',
        source: 'world-resource:' + resource.id })),
    ...(model.flows.length ? [{
      id: 'maintain-network-delivery',
      objective: 'Keep the ' + model.flows.length +
        ' existing resource-transfer links useful and recover delivery when a link is interrupted.',
      source: 'world-flow-topology'
    }] : []),
    ...(comparison?.rows ?? []).filter(row => row.scenarioId !== 'no-change').slice(0, 4)
      .map(row => ({ id: 'recover-' + slug(row.scenarioId),
        objective: 'Reduce unmet demand and restore stable operation under stress scenario ' + row.scenarioId + '.',
        source: 'paired-scenario:' + row.scenarioId }))
  ].slice(0, 12);
  const assetRequests = [
    ...model.nodes.map(node => ({ assetId: 'node-' + slug(node.id) + '-' + sha(node.id).slice(0, 6),
      kind: 'environment', semanticRole: 'world_node_visualization', sourceNodeId: node.id })),
    ...model.resources.map(resource => ({ assetId: 'resource-' + slug(resource.id) + '-' + sha(resource.id).slice(0, 6),
      kind: 'icon', semanticRole: 'resource_indicator', sourceResourceId: resource.id })),
    ...model.flows.map(flow => ({ assetId: 'flow-' + slug(flow.id) + '-' + sha(flow.id).slice(0, 6),
      kind: 'vfx', semanticRole: 'resource_transfer_visualization', sourceFlowId: flow.id }))
  ].slice(0, 64);
  // Stage A is deliberately a small anchor set: two representative world locations
  // plus the most consequential resource. Secondary props/flows are selected after
  // the first playable build reveals an actual composition gap.
  const resourcePriority = model.resources.map(resource => ({
    resource,
    demand: model.nodes.reduce((sum, node) => sum + (node.demand[resource.id] ?? 0), 0),
    production: model.nodes.reduce((sum, node) => sum + (node.production[resource.id] ?? 0), 0)
  })).sort((a, b) => b.demand - a.demand || b.production - a.production ||
    a.resource.id.localeCompare(b.resource.id));
  const primaryResource = resourcePriority[0]?.resource;
  const consumerNode = model.nodes.filter(node =>
    Object.values(node.demand).some(value => value > 0))
    .sort((a, b) => Object.keys(b.demand).length - Object.keys(a.demand).length ||
      a.id.localeCompare(b.id))[0];
  const producerNode = model.nodes.filter(node =>
    Object.values(node.production).some(value => value > 0))
    .sort((a, b) => Object.keys(b.production).length - Object.keys(a.production).length ||
      a.id.localeCompare(b.id))[0];
  const primaryNodes = [...new Map([consumerNode, producerNode, ...model.nodes]
    .filter(Boolean).map(node => [node.id, node])).values()].slice(0, 2);
  const assetSetItems = [
    ...primaryNodes.map(node => {
      const id = 'node-' + slug(node.id) + '-' + sha(node.id).slice(0, 6);
      const resourceSummary = resourceIds.map(resourceId => resourceId + ': stock ' +
        (node.stocks[resourceId] ?? 0) + ', production ' + (node.production[resourceId] ?? 0) +
        ', demand ' + (node.demand[resourceId] ?? 0)).join('; ').slice(0, 1000);
      return { assetId: id, kind: 'environment', role: 'Playable world location: ' + node.id,
        binding: { gameObjectId: 'world-node-' + slug(node.id) + '-' + sha(node.id).slice(0, 6) },
        pathBase: 'public/assets/worldforge/' + id,
        prompt: 'Create a distinctive, readable game environment asset representing the world node "' +
          node.id + '". Its functional identity comes from these resource flows: ' + resourceSummary +
          '. Communicate its role through architecture, silhouettes and environmental storytelling. It must be original, game-ready, clearly legible at gameplay scale, and visually consistent with the other assets in this set. Do not add text, labels, UI or invented resource objects.' };
    }),
    ...(primaryResource ? [(() => {
      const resource = primaryResource;
      const id = 'resource-' + slug(resource.id) + '-' + sha(resource.id).slice(0, 6);
      return { assetId: id, kind: 'icon', role: 'Primary resource indicator: ' + resource.id,
        binding: { gameObjectId: 'world-resource-' + slug(resource.id) + '-' + sha(resource.id).slice(0, 6) },
        pathBase: 'public/assets/worldforge/' + id,
        prompt: 'Create one instantly recognizable game UI resource icon for "' + resource.id +
          '" measured in ' + resource.unit + '. It is the most consequential resource in this world model. Use a simple bold silhouette, strong small-size readability and no text, numbers, border or background scene.' };
    })()] : [])
  ];
  const hue = Number.parseInt(sha(model.id).slice(0, 6), 16) % 360;
  const hslHex = (h, s, l) => {
    const k = n => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const channel = n => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))));
    return '#' + [channel(0), channel(8), channel(4)]
      .map(value => value.toString(16).padStart(2, '0')).join('');
  };
  const styleBible = {
    styleId: 'worldforge-' + slug(model.id).slice(0, 40) + '-' + sha(model.id).slice(0, 6),
    palette: [
      hslHex(hue, 0.42, 0.16), hslHex(hue + 8, 0.48, 0.30),
      hslHex(hue + 34, 0.62, 0.52), hslHex(hue + 168, 0.40, 0.68),
      hslHex(hue + 205, 0.28, 0.86)
    ],
    camera: 'Choose a camera framing that makes this world graph and its connected locations readable; keep perspective and scale consistent across every asset.',
    lighting: 'Use one coherent directional lighting model across locations, resource icons and effects; preserve strong gameplay-scale contrast.',
    outline: 'Use consistent silhouette separation and restrained edge definition; prioritize readability over decorative detail.',
    scale: 'Keep objects and locations at a consistent authored scale so assets can coexist in one playable world.',
    mood: simulation.metrics.unmetDemand > 0
      ? 'Resource-constrained and resilient; communicate pressure and recovery without visual noise.'
      : 'Stable and exploratory; communicate a functioning connected world while keeping critical signals legible.'
  };
  const assetSetDraft = {
    styleBible,
    artDirection: 'Create one cohesive visual identity for the emergent world "' + model.id +
      '". Its systems include ' + model.resources.map(item => item.id + ' (' + item.unit + ')').join(', ') +
      '. The world contains ' + model.nodes.length + ' connected locations and ' + model.flows.length +
      ' resource links. Let the world structure and its observed behavior inform the visual language; do not assume a genre or reuse unrelated game templates.',
    negativeConstraints: 'No text, watermarks, logos, UI mockups, unrelated genre clichés, duplicate silhouettes or visual elements that imply resources not present in the world.',
    assets: assetSetItems
  };
  assetSetDraft.artDirection = assetSetDraft.artDirection.slice(0, 980);
  for (const asset of assetSetDraft.assets) asset.prompt = asset.prompt.slice(0, 1700);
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
      worldSystems: model.resources.map(resource => ({
        resourceId: resource.id, unit: resource.unit,
        totalInitialStock: model.nodes.reduce((sum, node) => sum + (node.stocks[resource.id] ?? 0), 0),
        totalProductionPerTick: model.nodes.reduce((sum, node) => sum + (node.production[resource.id] ?? 0), 0),
        totalDemandPerTick: model.nodes.reduce((sum, node) => sum + (node.demand[resource.id] ?? 0), 0),
        storageLossPerTick: resource.storageLossPerTick
      })),
      worldGraph: { nodeIds: model.nodes.map(node => node.id),
        resourceIds, flowIds: model.flows.map(flow => flow.id) },
      interactiveControls: [
        ...model.nodes.filter(node => Object.keys(node.production).length).map(node => ({
          id: 'production-' + slug(node.id), eventKind: 'production_multiplier',
          targetId: node.id, min: 0, max: 2, defaultValue: 1
        })),
        ...model.nodes.filter(node => Object.keys(node.demand).length).map(node => ({
          id: 'demand-' + slug(node.id), eventKind: 'demand_multiplier',
          targetId: node.id, min: 0, max: 2, defaultValue: 1
        })),
        ...model.flows.map(flow => ({
          id: 'flow-' + slug(flow.id), eventKind: 'flow_disabled',
          targetId: flow.id, values: [false, true], defaultValue: false
        }))
      ],
      scenarioFindings: (comparison?.rows ?? []).map(row => ({
        scenarioId: row.scenarioId,
        baselineUnmetDemand: row.baseline.unmetDemand,
        candidateUnmetDemand: row.candidate.unmetDemand,
        unmetDemandDelta: row.unmetDemandDelta,
        baselineLosses: row.baseline.losses,
        candidateLosses: row.candidate.losses,
        lossDelta: row.lossDelta
      })),
      playerAgency: 'Player choices are translated into bounded, typed simulation inputs; no arbitrary code or external effects.',
      failStates: [
        ...(simulation.metrics.unmetDemand > 0 ? ['unmet_resource_demand'] : []),
        ...(simulation.metrics.spill > 0 ? ['capacity_spill'] : []),
        ...(model.flows.length ? ['network_disruption'] : []),
        ...((comparison?.rows ?? []).some(row => row.candidate.unmetDemand > 0) ? ['stress_cascade'] : []),
        ...(!simulation.metrics.unmetDemand && !simulation.metrics.spill && !model.flows.length ? ['unstable_world_state'] : [])
      ],
      successStates: [
        'resource_ledger_balanced',
        ...(simulation.metrics.unmetDemand === 0 ? ['baseline_demand_met'] : []),
        ...(model.flows.length ? ['network_delivery_maintained'] : []),
        ...((comparison?.rows ?? []).some(row => row.unmetDemandDelta > 0) ? ['stress_resilience_improved'] : [])
      ]
    },
    assetRequests,
    assetRequestSummary: { total: model.resources.length + model.nodes.length + model.flows.length,
      included: assetRequests.length, omitted: Math.max(0, model.resources.length + model.nodes.length + model.flows.length - assetRequests.length) },
    assetSetDraft,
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
  const digest = sha(payload);
  const bindingPayload = {
    schema: 'nyaninja/worldforge-project-binding/v1', briefDigest: digest,
    worldDigest: model.digest, simulationDigest: simulation.digest,
    comparisonDigest: comparison?.digest ?? null, worldId: model.id, seed: model.seed
  };
  const bindingDigest = sha(bindingPayload);
  const projectBindingFile = Object.freeze({
    path: 'worldforge/brief-binding.json', digest: bindingDigest,
    content: JSON.stringify({ ...bindingPayload, digest: bindingDigest }, null, 2) + '\n'
  });
  return Object.freeze({ ...payload, digest, projectBindingFile });
}

export function verifyWorldGameBrief(brief) {
  if (!brief || brief.schema !== 'nyaninja/worldforge-game-brief/v1' ||
      !HASH.test(brief.digest ?? '') || !HASH.test(brief.world?.digest ?? '') ||
      !HASH.test(brief.simulation?.digest ?? '') ||
      !Array.isArray(brief.world?.resources) || !Array.isArray(brief.world?.nodes) ||
      !Array.isArray(brief.world?.flows) || !Array.isArray(brief.assetRequests) ||
      !brief.assetSetDraft || !Array.isArray(brief.assetSetDraft.assets) ||
      brief.assetSetDraft.assets.length < 2 || brief.assetSetDraft.assets.length > 6 ||
      !validateToolArguments(GAME_ASSET_SET_INPUT_SCHEMA, brief.assetSetDraft).ok ||
      !Array.isArray(brief.gameDesign?.gameplayObjectives) ||
      brief.simulation?.simulationOnly !== true ||
      brief.simulation?.realWorldValidated !== false ||
      brief.authority?.executionAuthority !== 'none' ||
      brief.authority?.assetsGenerated !== false ||
      brief.realityLoop?.simulatedEvidenceCannotSatisfyRuntimeChecks !== true ||
      brief.realityLoop?.unknownAndNotRunAreNotPass !== true) return false;
  const { digest, journalReceipt: _journalReceipt, projectBindingFile, ...payload } = brief;
  if (sha(payload) !== digest || projectBindingFile?.path !== 'worldforge/brief-binding.json' ||
      typeof projectBindingFile.content !== 'string' || !HASH.test(projectBindingFile.digest ?? '')) return false;
  try {
    const binding = JSON.parse(projectBindingFile.content);
    const { digest: bindingDigest, ...bindingPayload } = binding;
    return binding.schema === 'nyaninja/worldforge-project-binding/v1' &&
      bindingDigest === projectBindingFile.digest && sha(bindingPayload) === bindingDigest &&
      binding.briefDigest === digest && binding.worldDigest === brief.world.digest &&
      binding.simulationDigest === brief.simulation.digest;
  } catch {
    return false;
  }
}

/** Verify the project-side marker against the exact journaled brief and frozen workspace file hash. */
export function verifyWorldForgeProjectBinding({ file, briefReceipt } = {}) {
  const unknown = reason => Object.freeze({ status: 'unknown', reason });
  if (file?.path !== 'worldforge/brief-binding.json' || typeof file.content !== 'string' ||
      typeof file.sha256 !== 'string' || !HASH.test(file.sha256) ||
      briefReceipt?.name !== 'cognition.worldforge_game_brief_created' ||
      !HASH.test(briefReceipt.output?.briefDigest ?? '')) {
    return unknown('WORLD_FORGE_BINDING_INPUT_INVALID');
  }
  const sourceSha256 = createHash('sha256').update(file.content).digest('hex');
  if (sourceSha256 !== file.sha256) return unknown('WORLD_FORGE_BINDING_FILE_HASH_MISMATCH');
  try {
    const binding = JSON.parse(file.content);
    const { digest: bindingDigest, ...bindingPayload } = binding;
    const valid = binding.schema === 'nyaninja/worldforge-project-binding/v1' &&
      HASH.test(bindingDigest ?? '') && sha(bindingPayload) === bindingDigest &&
      binding.briefDigest === briefReceipt.output.briefDigest &&
      binding.worldDigest === briefReceipt.input?.worldDigest &&
      binding.simulationDigest === briefReceipt.input?.simulationDigest &&
      (binding.comparisonDigest ?? null) === (briefReceipt.input?.comparisonDigest ?? null);
    if (!valid) return unknown('WORLD_FORGE_BINDING_LINEAGE_INVALID');
    return Object.freeze({
      status: 'verified', path: file.path, sourceSha256,
      briefDigest: binding.briefDigest, worldDigest: binding.worldDigest,
      simulationDigest: binding.simulationDigest,
      comparisonDigest: binding.comparisonDigest ?? null,
      worldId: binding.worldId, seed: binding.seed
    });
  } catch {
    return unknown('WORLD_FORGE_BINDING_FILE_INVALID');
  }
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

/**
 * Derive a Reality observation from the actual project_build tool receipt in the
 * Mission journal. The journal receipt is the source; callers cannot invent
 * browser/playtest statuses. This is receipt-derived, not an independent release
 * attestation: the verifier boundary remains explicit.
 */
export function createWorldGameRealityObservationFromBuildReceipt({ briefDigest, buildReceipt } = {}) {
  const validDigest = value => typeof value === 'string' && HASH.test(value);
  const output = buildReceipt?.output;
  const artifactDigest = output?.artifactManifest?.artifactDigest;
  if (!validDigest(briefDigest) || buildReceipt?.kind !== 'tool' ||
      buildReceipt?.name !== 'project_build' || buildReceipt?.status !== 'ok' ||
      !validDigest(buildReceipt?.hash) || !validDigest(artifactDigest) ||
      output?.artifactPreview?.status !== 'available' ||
      (output.artifactPreview.artifactDigest && output.artifactPreview.artifactDigest !== artifactDigest) ||
      output?.worldforgeBinding?.status !== 'verified' ||
      output.worldforgeBinding.briefDigest !== briefDigest ||
      output.worldforgeBinding.path !== 'worldforge/brief-binding.json' ||
      !validDigest(output.worldforgeBinding.sourceSha256)) {
    throw new Error('WORLDFORGE_GAME_BUILD_RECEIPT_INVALID');
  }
  const browser = output.browserEvidence ?? {};
  const audit = output.assetAudit ?? {};
  const ledger = output.claimLedger ?? null;
  const browserBound = browser.artifactDigest === artifactDigest;
  const checks = [];
  const add = (id, status, value) => checks.push({
    id, status, evidenceRef: 'mission-journal:' + String(buildReceipt.id),
    evidenceDigest: sha({ receiptHash: buildReceipt.hash, id, value })
  });
  add('worldforge-brief-source-binding', 'observed', output.worldforgeBinding);
  add('build-artifact-identity', 'observed', {
    artifactDigest, workspaceRevision: output.artifactManifest.workspaceRevision ?? null,
    planDigest: output.artifactManifest.planDigest ?? null
  });
  const auditStatus = audit.status === 'verified' ? 'observed'
    : audit.status === 'failed' ? 'failed'
      : audit.status === 'inconclusive' ? 'unknown' : 'not_run';
  add('asset-manifest-and-usage-audit', auditStatus, {
    artifactFiles: (output.artifactManifest.files ?? []).map(file => ({
      path: file.path, sha256: file.sha256
    })),
    audit
  });
  const browserStatus = !browserBound ? 'unknown'
    : browser.status === 'inspected' ? 'observed'
      : browser.status === 'failed' ? 'failed'
        : browser.status === 'inconclusive' ? 'unknown' : 'not_run';
  add('browser-runtime-render', browserStatus, browser);
  const gameplayBound = ledger && ledger.artifactDigest === artifactDigest;
  const gameplayStatus = !gameplayBound ? 'not_run'
    : ledger.verdict === 'proven' ? 'observed'
      : ledger.verdict === 'unplayable' ? 'failed'
        : ledger.verdict === 'partial' ? 'unknown' : 'not_run';
  add('gameplay-claim-ledger', gameplayStatus, ledger ?? { status: 'not_run' });
  const workspaceStatus = output.workspaceIntegrityStatus === 'verified' &&
    Number.isSafeInteger(output.artifactManifest.workspaceRevision) ? 'observed' : 'unknown';
  add('source-workspace-identity', workspaceStatus, {
    workspaceIntegrityStatus: output.workspaceIntegrityStatus ?? 'unknown',
    workspaceRevision: output.artifactManifest.workspaceRevision ?? null
  });
  const status = checks.some(item => item.status === 'failed') ? 'failed'
    : checks.every(item => item.status === 'observed') ? 'observed'
      : checks.some(item => item.status === 'unknown') ? 'unknown' : 'not_run';
  const assetManifestDigest = sha({
    artifactDigest,
    assetFiles: (output.artifactManifest.files ?? []).filter(file =>
      typeof file?.path === 'string' && /(?:^|\\/)assets\\//.test(file.path)),
    assetAudit: audit
  });
  const payload = {
    schema: 'nyaninja/worldforge-game-reality/v1',
    briefDigest, buildArtifactDigest: artifactDigest, assetManifestDigest,
    status, checks,
    evidenceBoundary: {
      callerReported: false, missionJournalDerived: true,
      buildReceiptId: String(buildReceipt.id),
      buildReceiptHash: buildReceipt.hash,
      assetManifestDigestSource: 'build_artifact_file_manifest_and_asset_usage_audit',
      independentlyVerified: false,
      simulationEvidenceCountedAsRuntime: false,
      productionPromotion: false
    },
    authority: { worldMutated: false, candidatePromoted: false, executionAuthority: 'none' }
  };
  return Object.freeze({ ...payload, digest: sha(payload) });
}

export function verifyWorldGameRealityObservation(observation) {
  if (!observation || observation.schema !== 'nyaninja/worldforge-game-reality/v1' ||
      !HASH.test(observation.digest ?? '') ||
      observation.evidenceBoundary?.independentlyVerified !== false ||
      observation.authority?.candidatePromoted !== false ||
      observation.authority?.executionAuthority !== 'none') return false;
  const callerReported = observation.evidenceBoundary?.callerReported === true;
  const missionDerived = observation.evidenceBoundary?.callerReported === false &&
    observation.evidenceBoundary?.missionJournalDerived === true &&
    typeof observation.evidenceBoundary?.buildReceiptId === 'string' &&
    HASH.test(observation.evidenceBoundary?.buildReceiptHash ?? '');
  if (!callerReported && !missionDerived) return false;
  const { digest, journalReceipt: _journalReceipt, ...payload } = observation;
  return sha(payload) === digest;
}
