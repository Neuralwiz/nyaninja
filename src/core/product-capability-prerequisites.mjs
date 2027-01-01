/**
 * Product-operation prerequisite resolution on the existing Capability Graph.
 * This describes missing inputs and available producers. It does not authorize,
 * schedule or execute tools, and it is not a second planner.
 */
import { analyzeCapabilityPrerequisites, createCapabilityGraph } from './capability-graph.mjs';
import { classifyToolOutcome } from './tool-outcome-classification.mjs';

export const PRODUCT_CAPABILITY_PREREQUISITE_SCHEMA = 'nyaninja/product-capability-prerequisites/v1';
const SHA256 = /^[a-f0-9]{64}$/;
const VIEW_NAME = /^(front|side|three-quarter|hero)$/i;
const MAX_DEPTH = 4;
const maturity = Object.freeze({
  implementation: 'present',
  integration: 'connected',
  verification: 'passed',
  deployment: 'not_applicable'
});

const capability = (id, title, description, inputs, outputs, evidence) => Object.freeze({
  id, version: '1.0.0', domain: 'product', title, description, maturity, inputs, outputs, evidence
});

export function createProductCapabilityGraph() {
  return createCapabilityGraph({
    capabilities: [
      capability(
        'chat_asset_compile_graph',
        'Compile stored candidate',
        'Stores a candidate GLB from an authored morphology graph.',
        [{ id: 'graph', type: 'nyaninja.product.asset-graph.v1' }],
        [{ id: 'candidate', type: 'nyaninja.product.candidate-glb.v1' }],
        [{ kind: 'source', ref: 'src/core/chat-asset-tools.mjs' }]
      ),
      capability(
        'application_invoke',
        'Construct native geometry',
        'Builds measurable geometry on the existing Blender computer and can export a workspace GLB.',
        [{ id: 'requirements', type: 'nyaninja.product.construction-brief.v1' }],
        [{ id: 'workspace-glb', type: 'nyaninja.product.workspace-glb.v1' }],
        [{ kind: 'source', ref: 'src/core/application-bridge-tools.mjs' }]
      ),
      capability(
        'chat_asset_import_engine_manifest',
        'Import constructed GLB',
        'Stores a Blender-exported GLB in the existing project inventory.',
        [{ id: 'workspace-glb', type: 'nyaninja.product.workspace-glb.v1' }],
        [{ id: 'candidate', type: 'nyaninja.product.candidate-glb.v1' }],
        [{ kind: 'source', ref: 'src/core/chat-asset-tools.mjs' }]
      ),
      capability(
        'chat_asset_inspect',
        'Inspect stored candidate',
        'Reads the exact stored GLB revision and records structural evidence.',
        [{ id: 'candidate', type: 'nyaninja.product.candidate-glb.v1' }],
        [{ id: 'inspection', type: 'nyaninja.product.inspection.v1' }],
        [{ kind: 'source', ref: 'src/core/chat-asset-tools.mjs' }, { kind: 'test', ref: 'test/construction-finish-guard.test.mjs' }]
      ),
      capability(
        'chat_asset_render_preview',
        'Publish rendered preview',
        'Renders an already stored candidate and publishes a raster view. Does not verify visual quality.',
        [{ id: 'candidate', type: 'nyaninja.product.candidate-glb.v1' }],
        [{ id: 'raster', type: 'nyaninja.product.raster-view.v1' }],
        [{ kind: 'source', ref: 'src/core/chat-asset-tools.mjs' }, { kind: 'test', ref: 'test/glb-preview-delivery.test.mjs' }]
      ),
      capability(
        'chat_asset_import_render',
        'Import published raster',
        'Publishes an existing workspace raster into the project asset store.',
        [{ id: 'workspace-image', type: 'nyaninja.product.workspace-image.v1' }],
        [{ id: 'raster', type: 'nyaninja.product.raster-view.v1' }],
        [{ kind: 'source', ref: 'src/core/chat-asset-tools.mjs' }]
      ),
      capability(
        'chat_asset_render_evidence',
        'Verify published raster views',
        'Verifies an exact stored candidate and already published raster views. This capability does not render.',
        [
          { id: 'candidate', type: 'nyaninja.product.candidate-glb.v1' },
          { id: 'raster', type: 'nyaninja.product.raster-view.v1' }
        ],
        [{ id: 'evidence', type: 'nyaninja.product.render-evidence.v1' }],
        [{ kind: 'source', ref: 'src/core/chat-asset-tools.mjs' }, { kind: 'test', ref: 'test/glb-preview-delivery.test.mjs' }]
      )
    ],
    connections: [
      { from: { capability: 'chat_asset_compile_graph', port: 'candidate' }, to: { capability: 'chat_asset_inspect', port: 'candidate' }, evidence: 'inspect reads the stored candidate identity' },
      { from: { capability: 'chat_asset_compile_graph', port: 'candidate' }, to: { capability: 'chat_asset_render_preview', port: 'candidate' }, evidence: 'preview hydrates the stored candidate' },
      { from: { capability: 'chat_asset_compile_graph', port: 'candidate' }, to: { capability: 'chat_asset_render_evidence', port: 'candidate' }, evidence: 'evidence binds the stored candidate hash' },
      { from: { capability: 'application_invoke', port: 'workspace-glb' }, to: { capability: 'chat_asset_import_engine_manifest', port: 'workspace-glb' }, evidence: 'import stores the constructed GLB' },
      { from: { capability: 'chat_asset_import_engine_manifest', port: 'candidate' }, to: { capability: 'chat_asset_inspect', port: 'candidate' }, evidence: 'inspect reads the imported candidate identity' },
      { from: { capability: 'chat_asset_import_engine_manifest', port: 'candidate' }, to: { capability: 'chat_asset_render_preview', port: 'candidate' }, evidence: 'preview hydrates the imported candidate' },
      { from: { capability: 'chat_asset_import_engine_manifest', port: 'candidate' }, to: { capability: 'chat_asset_render_evidence', port: 'candidate' }, evidence: 'evidence binds the imported candidate hash' },
      { from: { capability: 'chat_asset_render_preview', port: 'raster' }, to: { capability: 'chat_asset_render_evidence', port: 'raster' }, evidence: 'evidence requires already published raster asset IDs' },
      { from: { capability: 'chat_asset_import_render', port: 'raster' }, to: { capability: 'chat_asset_render_evidence', port: 'raster' }, evidence: 'imported rasters can satisfy the same published-view input' }
    ]
  });
}

const PRODUCT_GRAPH = createProductCapabilityGraph();

function failureCode(row) {
  const output = row?.output;
  if (typeof output === 'string' && /^[A-Z0-9_:-]{1,120}$/.test(output)) return output;
  if (output && typeof output === 'object') {
    for (const key of ['failureCode', 'error', 'reason', 'code']) {
      if (typeof output[key] === 'string' && /^[A-Z0-9_:-]{1,120}$/.test(output[key])) return output[key];
    }
  }
  return row?.status === 'failed' || row?.status === 'blocked' ? 'TOOL_EXECUTION_FAILED' : null;
}

const DELIVERY_TOOLS = new Set([
  'chat_asset_compile_graph', 'chat_asset_import_candidate', 'chat_asset_import_chunks',
  'chat_asset_import_engine_manifest', 'chat_asset_revise_graph', 'chat_asset_repair_draft'
]);

export function productPrerequisiteState(rows = []) {
  let candidate = null, inspection = null, render = null, workspaceGlb = null;
  const publishedViews = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row?.kind !== 'tool' || row.status !== 'ok') continue;
    const output = row.output ?? {};
    if (row.name === 'application_invoke' && output.isolateVerification !== true &&
        SHA256.test(output.glb?.sha256 ?? output.delivery?.glbSha256 ?? '')) {
      workspaceGlb = Object.freeze({
        sha256: output.glb?.sha256 ?? output.delivery.glbSha256,
        path: output.glb?.path ?? null,
        manifestPath: output.delivery?.manifestPath ?? output.packaged?.manifestPath ?? null,
        manifestSha256: output.delivery?.manifestSha256 ?? output.packaged?.manifestSha256 ?? null
      });
    }
    if (DELIVERY_TOOLS.has(row.name) && output.status === 'candidate_stored' &&
        output.chatAsset?.assetId && SHA256.test(output.chatAsset.sha256 ?? '')) {
      if (candidate?.assetId !== output.chatAsset.assetId || candidate?.sha256 !== output.chatAsset.sha256) {
        candidate = output.chatAsset;
        inspection = null;
        render = null;
        publishedViews.length = 0;
      }
    }
    if (!candidate) continue;
    if (row.name === 'chat_asset_inspect' && classifyToolOutcome(row) === 'success' &&
        output.assetId === candidate.assetId && output.sha256 === candidate.sha256) {
      inspection = output;
    }
    if (row.name === 'chat_asset_render_preview' && output.candidateSha256 === candidate.sha256 &&
        typeof output.assetId === 'string' && output.assetId && SHA256.test(output.sha256 ?? '')) {
      publishedViews.push(Object.freeze({
        assetId: output.assetId, sha256: output.sha256, producer: row.name, view: output.view ?? null
      }));
    }
    if (row.name === 'chat_asset_import_render' && typeof output.assetId === 'string' &&
        output.assetId && SHA256.test(output.sha256 ?? '')) {
      publishedViews.push(Object.freeze({
        assetId: output.assetId, sha256: output.sha256, producer: row.name, view: null
      }));
    }
    if (row.name === 'chat_asset_render_evidence' && classifyToolOutcome(row) === 'success' &&
        output.model?.assetId === candidate.assetId && output.model?.sha256 === candidate.sha256 &&
        output.inputEvidence === 'verified') {
      render = output;
    }
  }
  return Object.freeze({
    candidate, inspection, render, workspaceGlb,
    publishedViews: Object.freeze(publishedViews),
    publishedRaster: publishedViews.length > 0,
    visualQuality: 'not_verified',
    physicalValidity: 'not_verified'
  });
}

function suppliedPorts(state, graph = PRODUCT_GRAPH) {
  const supplied = [];
  const hasPort = (capability, port) => graph.capabilities
    .find(node => node.id === capability)?.inputs.some(item => item.id === port);
  if (state.candidate) {
    for (const capability of ['chat_asset_inspect', 'chat_asset_render_preview', 'chat_asset_render_evidence']) {
      if (hasPort(capability, 'candidate')) supplied.push({ capability, port: 'candidate' });
    }
  }
  if (state.workspaceGlb && hasPort('chat_asset_import_engine_manifest', 'workspace-glb')) {
    supplied.push({ capability: 'chat_asset_import_engine_manifest', port: 'workspace-glb' });
  }
  if ((state.publishedRaster || (Array.isArray(state.render?.suppliedViewIds) && state.render.suppliedViewIds.length > 0) ||
      state.render?.inputEvidence === 'verified') && hasPort('chat_asset_render_evidence', 'raster')) {
    supplied.push({ capability: 'chat_asset_render_evidence', port: 'raster' });
  }
  return supplied;
}

function producersFor(graph, capabilityId, port) {
  return [...new Set(graph.connections
    .filter(edge => edge.to.capability === capabilityId && edge.to.port === port)
    .map(edge => edge.from.capability))].sort();
}

function walkProducers(graph, capabilityId, missingPorts, depth, seen) {
  if (depth > MAX_DEPTH) return { producers: [], cyclic: false, truncated: true };
  if (seen.has(capabilityId)) return { producers: [], cyclic: true, truncated: false };
  const nextSeen = new Set(seen);
  nextSeen.add(capabilityId);
  const producers = [];
  let cyclic = false;
  let truncated = false;
  for (const port of missingPorts) {
    for (const producer of producersFor(graph, capabilityId, port)) {
      producers.push(producer);
      const node = graph.capabilities.find(item => item.id === producer);
      const nestedMissing = (node?.inputs ?? []).filter(input => input.required).map(input => input.id);
      const nested = walkProducers(graph, producer, nestedMissing, depth + 1, nextSeen);
      cyclic = cyclic || nested.cyclic;
      truncated = truncated || nested.truncated;
    }
  }
  return { producers: [...new Set(producers)], cyclic, truncated };
}

function classifyMissing({ toolName, state, args, available, remainingUsd, analysis, walk, receipts }) {
  if (Number.isFinite(remainingUsd) && remainingUsd <= 0 &&
      ['chat_asset_compile_graph', 'chat_asset_render_preview', 'chat_asset_import_render'].includes(toolName)) {
    return 'resource_exhaustion';
  }
  if (walk.cyclic) return 'cyclic_prerequisite';
  const history = Array.isArray(receipts) ? receipts : [];
  const interrupted = history.some((row, index) => {
    if (row?.kind !== 'tool' || row.name !== toolName || row.status !== 'unknown') return false;
    // Only reconcile read-only render evidence with a later verified result for the exact inputs.
    if (toolName !== 'chat_asset_render_evidence') return true;
    const input = row.input;
    if (!input?.candidateId || !SHA256.test(input.candidateSha256 ?? '') ||
        !Array.isArray(input.viewIds) || !input.viewIds.length) return true;
    return !history.slice(index + 1).some(later =>
      later?.kind === 'tool' && later.name === toolName && later.status === 'ok' &&
      classifyToolOutcome(later) === 'success' &&
      later.output?.inputEvidence === 'verified' &&
      later.output?.model?.assetId === input.candidateId &&
      later.output?.model?.sha256 === input.candidateSha256 &&
      Array.isArray(later.output?.suppliedViewIds) &&
      JSON.stringify(later.output.suppliedViewIds) === JSON.stringify(input.viewIds));
  });
  if (interrupted) return 'interrupted_execution';
  if (toolName === 'chat_asset_render_evidence') {
    const viewIds = Array.isArray(args?.viewIds) ? args.viewIds : [];
    if (viewIds.some(id => VIEW_NAME.test(String(id))) && !state.publishedRaster) return 'invalid_artifact_identity';
    if (args?.candidateSha256 && state.candidate && args.candidateSha256 !== state.candidate.sha256) return 'stale_evidence';
    if (!state.candidate) return 'missing_artifact';
    if (!state.publishedRaster && state.render?.inputEvidence !== 'verified') return 'missing_artifact';
  }
  if ((toolName === 'chat_asset_inspect' || toolName === 'chat_asset_render_preview') && !state.candidate) {
    return 'missing_artifact';
  }
  const producerAvailable = walk.producers.some(name => available.has(name));
  if (analysis.unresolvedInputs.length && !producerAvailable && walk.producers.length) return 'missing_capability';
  if (analysis.unresolvedInputs.length && !walk.producers.length) return 'missing_knowledge';
  if (analysis.unresolvedInputs.length) return 'missing_artifact';
  return 'ready';
}

/**
 * Resolve whether a selected product operation has the artifacts it needs.
 * Missing write producers are reported, never auto-executed.
 */
export function resolveCapabilityPrerequisites({
  toolName,
  arguments: args = {},
  receipts = [],
  availableTools = [],
  remainingUsd = null,
  graph = PRODUCT_GRAPH
} = {}) {
  const mapped = graph.capabilities.some(node => node.id === toolName);
  if (!mapped) {
    return Object.freeze({
      schema: PRODUCT_CAPABILITY_PREREQUISITE_SCHEMA,
      mapped: false,
      status: 'unmapped',
      toolName: typeof toolName === 'string' ? toolName : null,
      authority: 'descriptive_only',
      execution: 'not_performed',
      permissionsChanged: false
    });
  }
  const state = productPrerequisiteState(receipts);
  const supplied = suppliedPorts(state, graph);
  const analysis = analyzeCapabilityPrerequisites(graph, { target: toolName, supplied });
  const available = new Set(Array.isArray(availableTools) ? availableTools : []);
  const targetNode = graph.capabilities.find(node => node.id === toolName);
  const currentMissing = targetNode.inputs
    .filter(port => port.required && !supplied.some(item => item.capability === toolName && item.port === port.id))
    .map(port => port.id);
  const walk = walkProducers(graph, toolName, currentMissing, 1, new Set());
  const producers = walk.producers.filter(name => name !== toolName);
  const producerReady = name => {
    const node = graph.capabilities.find(item => item.id === name);
    if (!node) return false;
    return node.inputs.every(port => !port.required || supplied.some(item => item.capability === name && item.port === port.id) ||
      (port.id === 'candidate' && Boolean(state.candidate)));
  };
  const availableProducers = producers
    .filter(name => available.has(name) && producerReady(name))
    .sort((left, right) => left.localeCompare(right));
  const producerRows = Array.isArray(receipts) ? receipts : [];
  const failedProducer = producers.find(name => producerRows.some(row =>
    row?.kind === 'tool' && row.status !== 'ok' &&
    (row.name === name || (name === 'chat_asset_compile_graph' && row.name === 'chat_asset_repair_draft' && state.candidate == null)) &&
    (state.candidate == null || row.input?.candidateSha256 === state.candidate.sha256 || row.output?.candidateSha256 === state.candidate.sha256)));
  let status = currentMissing.length || walk.cyclic ? 'blocked' : 'ready';
  let classification = classifyMissing({
    toolName, state, args, available, remainingUsd,
    analysis: { ...analysis, unresolvedInputs: currentMissing },
    walk, receipts
  });
  if (failedProducer && classification === 'missing_artifact') classification = 'failed_producer';
  if (classification !== 'ready' && classification !== 'unmapped') status = 'blocked';
  if (toolName === 'chat_asset_render_evidence' && Array.isArray(args?.viewIds) && state.publishedRaster) {
    const published = new Set(state.publishedViews.map(view => view.assetId));
    if (args.viewIds.some(id => !published.has(id) && VIEW_NAME.test(String(id)))) {
      status = 'blocked';
      classification = 'invalid_artifact_identity';
    }
  }
  const nextProducer = ['resource_exhaustion', 'cyclic_prerequisite', 'interrupted_execution'].includes(classification)
    ? null
    : availableProducers.find(name => name !== failedProducer) ?? availableProducers[0] ?? null;
  return Object.freeze({
    schema: PRODUCT_CAPABILITY_PREREQUISITE_SCHEMA,
    mapped: true,
    status,
    classification,
    toolName,
    requiredInputs: Object.freeze(graph.capabilities.find(node => node.id === toolName).inputs.filter(port => port.required).map(port => port.id)),
    existingInputs: Object.freeze(supplied.filter(item => item.capability === toolName).map(item => item.port)),
    unverifiedInputs: Object.freeze(toolName === 'chat_asset_render_evidence' && state.publishedRaster && state.render?.inputEvidence !== 'verified' ? ['raster'] : []),
    missingPrerequisites: Object.freeze(currentMissing),
    producers: Object.freeze(producers),
    availableProducers: Object.freeze(availableProducers),
    nextProducer,
    failedProducer: failedProducer ?? null,
    cyclic: walk.cyclic,
    truncated: walk.truncated,
    remainingUsd: Number.isFinite(remainingUsd) ? remainingUsd : null,
    candidate: state.candidate ? Object.freeze({ assetId: state.candidate.assetId, sha256: state.candidate.sha256 }) : null,
    publishedViewIds: Object.freeze(state.publishedViews.map(view => view.assetId)),
    graphDigest: graph.digest,
    analysis,
    authority: 'descriptive_only',
    execution: 'not_performed',
    executionAuthorized: false,
    permissionsChanged: false,
    autoExecute: false
  });
}

export function productPrerequisiteToolHints(rows = [], availableTools = [], { physicalProof = false } = {}) {
  const state = productPrerequisiteState(rows);
  const available = new Set(availableTools);
  if (!state.candidate && state.workspaceGlb) {
    return ['chat_asset_import_engine_manifest'].filter(name => available.has(name));
  }
  if (!state.candidate && physicalProof && available.has('application_invoke')) {
    return ['application_discover', 'application_invoke', 'chat_asset_import_engine_manifest'].filter(name => available.has(name));
  }
  if (!state.candidate) return ['chat_asset_compile_graph'].filter(name => available.has(name));
  if (!state.inspection) return ['chat_asset_inspect'].filter(name => available.has(name));
  if (!state.publishedRaster && state.render?.inputEvidence !== 'verified') {
    const preview = resolveCapabilityPrerequisites({
      toolName: 'chat_asset_render_evidence',
      receipts: rows,
      availableTools
    });
    return preview.nextProducer ? [preview.nextProducer] : [];
  }
  if (!Array.isArray(state.render?.suppliedViewIds) || state.render.suppliedViewIds.length === 0) {
    return ['chat_asset_render_evidence'].filter(name => available.has(name));
  }
  return [];
}
