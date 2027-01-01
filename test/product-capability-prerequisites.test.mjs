import test from 'node:test';
import assert from 'node:assert/strict';
import { createCapabilityGraph } from '../src/core/capability-graph.mjs';
import {
  createProductCapabilityGraph,
  productPrerequisiteState,
  productPrerequisiteToolHints,
  resolveCapabilityPrerequisites
} from '../src/core/product-capability-prerequisites.mjs';
import { constructionFeedback } from '../src/core/construction-finish-guard.mjs';
import { compileMissionCapabilities } from '../src/core/mission-capability-compile.mjs';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';

const candidate = {
  kind: 'tool', name: 'chat_asset_compile_graph', status: 'ok',
  output: { status: 'candidate_stored', chatAsset: { assetId: 'candidate-a', sha256: 'a'.repeat(64) } }
};
const inspect = {
  kind: 'tool', name: 'chat_asset_inspect', status: 'ok',
  output: { assetId: 'candidate-a', sha256: 'a'.repeat(64) }
};
const preview = {
  kind: 'tool', name: 'chat_asset_render_preview', status: 'ok',
  output: { assetId: 'render-' + 'b'.repeat(32), sha256: 'b'.repeat(64), candidateId: 'candidate-a', candidateSha256: 'a'.repeat(64), view: 'three-quarter' }
};
const tools = ['chat_asset_compile_graph', 'chat_asset_inspect', 'chat_asset_render_preview', 'chat_asset_import_render', 'chat_asset_render_evidence'];

test('product capability graph expresses typed raster prerequisites for evidence', () => {
  const graph = createProductCapabilityGraph();
  const evidence = graph.capabilities.find(node => node.id === 'chat_asset_render_evidence');
  assert.deepEqual(evidence.inputs.map(port => port.id), ['candidate', 'raster']);
  assert.equal(graph.connections.some(edge =>
    edge.from.capability === 'chat_asset_render_preview' && edge.to.capability === 'chat_asset_render_evidence' && edge.to.port === 'raster'
  ), true);
  assert.equal(graph.authority, 'descriptive_only');
});

test('missing published raster resolves to the preview producer instead of the verifier', () => {
  const resolution = resolveCapabilityPrerequisites({
    toolName: 'chat_asset_render_evidence',
    arguments: { candidateId: 'candidate-a', candidateSha256: 'a'.repeat(64), viewIds: ['front'] },
    receipts: [candidate, inspect],
    availableTools: tools
  });
  assert.equal(resolution.status, 'blocked');
  assert.equal(resolution.classification, 'invalid_artifact_identity');
  assert.equal(resolution.nextProducer, 'chat_asset_render_preview');
  assert.deepEqual(resolution.availableProducers, ['chat_asset_render_preview']);
  assert.equal(resolution.autoExecute, false);
  assert.equal(resolution.executionAuthorized, false);
  assert.deepEqual(productPrerequisiteToolHints([candidate, inspect], tools), ['chat_asset_render_preview']);
  assert.deepEqual(
    constructionFeedback([candidate, inspect], 'Skapa en 3D-modell och en rendered preview', tools).toolHints,
    ['chat_asset_render_preview']
  );
});

test('published preview receipts make evidence reachable without regenerating geometry', () => {
  const state = productPrerequisiteState([candidate, inspect, preview]);
  assert.equal(state.publishedRaster, true);
  const resolution = resolveCapabilityPrerequisites({
    toolName: 'chat_asset_render_evidence',
    arguments: { candidateId: 'candidate-a', candidateSha256: 'a'.repeat(64), viewIds: [preview.output.assetId] },
    receipts: [candidate, inspect, preview],
    availableTools: tools
  });
  assert.equal(resolution.status, 'ready');
  assert.deepEqual(productPrerequisiteToolHints([candidate, inspect, preview], tools), ['chat_asset_render_evidence']);
});

test('a new candidate revision invalidates earlier raster prerequisites', () => {
  const revised = {
    kind: 'tool', name: 'chat_asset_revise_graph', status: 'ok',
    output: { status: 'candidate_stored', chatAsset: { assetId: 'candidate-b', sha256: 'c'.repeat(64), parentId: 'candidate-a' } }
  };
  const state = productPrerequisiteState([candidate, inspect, preview, revised]);
  assert.equal(state.candidate.assetId, 'candidate-b');
  assert.equal(state.publishedRaster, false);
  const resolution = resolveCapabilityPrerequisites({
    toolName: 'chat_asset_render_evidence',
    arguments: { candidateId: 'candidate-b', candidateSha256: 'c'.repeat(64), viewIds: [preview.output.assetId] },
    receipts: [candidate, inspect, preview, revised],
    availableTools: tools
  });
  assert.equal(resolution.status, 'blocked');
  assert.equal(resolution.classification, 'missing_artifact');
});

test('failure injection distinguishes unavailable producers, budget exhaustion, failed rendering and stale identity', () => {
  const unavailable = resolveCapabilityPrerequisites({
    toolName: 'chat_asset_render_evidence',
    arguments: { candidateId: 'candidate-a', candidateSha256: 'a'.repeat(64), viewIds: ['hero'] },
    receipts: [candidate, inspect],
    availableTools: ['chat_asset_inspect', 'chat_asset_render_evidence']
  });
  assert.equal(unavailable.classification, 'invalid_artifact_identity');
  assert.equal(unavailable.nextProducer, null);

  const exhausted = resolveCapabilityPrerequisites({
    toolName: 'chat_asset_render_preview',
    arguments: { candidateId: 'candidate-a', candidateSha256: 'a'.repeat(64) },
    receipts: [candidate, inspect],
    availableTools: tools,
    remainingUsd: 0
  });
  assert.equal(exhausted.classification, 'resource_exhaustion');

  const failed = resolveCapabilityPrerequisites({
    toolName: 'chat_asset_render_evidence',
    arguments: { candidateId: 'candidate-a', candidateSha256: 'a'.repeat(64), viewIds: ['render-' + 'b'.repeat(32)] },
    receipts: [candidate, inspect, {
      kind: 'tool', name: 'chat_asset_render_preview', status: 'failed',
      input: { candidateSha256: 'a'.repeat(64) },
      output: { failureCode: 'GLB_PREVIEW_OUTPUT_INVALID' }
    }],
    availableTools: tools
  });
  assert.equal(failed.classification, 'failed_producer');

  const stale = resolveCapabilityPrerequisites({
    toolName: 'chat_asset_render_evidence',
    arguments: { candidateId: 'candidate-a', candidateSha256: 'd'.repeat(64), viewIds: [preview.output.assetId] },
    receipts: [candidate, inspect, preview],
    availableTools: tools
  });
  assert.equal(stale.classification, 'stale_evidence');
});

test('cyclic product prerequisites cannot manufacture their own raster inputs', () => {
  const maturity = { implementation: 'present', integration: 'connected', verification: 'passed', deployment: 'not_applicable' };
  const graph = createCapabilityGraph({
    capabilities: [
      { id: 'chat_asset_render_preview', version: '1.0.0', domain: 'product', title: 'Preview', maturity,
        inputs: [{ id: 'evidence', type: 'nyaninja.product.render-evidence.v1' }],
        outputs: [{ id: 'raster', type: 'nyaninja.product.raster-view.v1' }], evidence: [] },
      { id: 'chat_asset_render_evidence', version: '1.0.0', domain: 'product', title: 'Evidence', maturity,
        inputs: [{ id: 'raster', type: 'nyaninja.product.raster-view.v1' }],
        outputs: [{ id: 'evidence', type: 'nyaninja.product.render-evidence.v1' }], evidence: [] }
    ],
    connections: [
      { from: { capability: 'chat_asset_render_preview', port: 'raster' }, to: { capability: 'chat_asset_render_evidence', port: 'raster' } },
      { from: { capability: 'chat_asset_render_evidence', port: 'evidence' }, to: { capability: 'chat_asset_render_preview', port: 'evidence' } }
    ]
  });
  const cyclic = resolveCapabilityPrerequisites({
    toolName: 'chat_asset_render_evidence',
    receipts: [candidate, inspect],
    availableTools: tools,
    graph
  });
  assert.equal(cyclic.status, 'blocked');
  assert.equal(cyclic.cyclic, true);
  assert.equal(cyclic.classification, 'cyclic_prerequisite');
});

test('mission compile maps product evidence tasks onto published raster prerequisites', () => {
  const compiled = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1',
      missionId: 'mission-product-prereq',
      projectId: 'project-product-prereq',
      maxParallelism: 1,
      tasks: [{
        id: 'verify-views', goal: 'Verify published views',
        capability: { id: 'chat_asset_render_evidence', version: '1' }, risk: 'read',
        permissions: ['workspace.read'], dependsOn: [], context: {},
        resultSchema: 'nyaninja/task-result/v1'
      }]
    },
    capabilityProfiles: [{ id: 'chat_asset_render_evidence', version: '1', permissions: ['workspace.read'], maxRisk: 'read' }]
  });
  const blocked = compileMissionCapabilities({ compiledPlan: compiled, receipts: [candidate, inspect] });
  assert.equal(blocked.tasks[0].prerequisites.status, 'blocked');
  assert.ok(blocked.tasks[0].prerequisites.missing.includes('raster'));
  const ready = compileMissionCapabilities({ compiledPlan: compiled, receipts: [candidate, inspect, preview] });
  assert.equal(ready.tasks[0].prerequisites.status, 'ready');
});

test('the Operator loop refuses render evidence before published raster inputs exist', async () => {
  let evidenceCalls = 0;
  const registry = new ToolRegistry()
    .register({
      name: 'chat_asset_compile_graph', description: 'store candidate', risk: 'write',
      execute: async () => candidate.output
    })
    .register({
      name: 'chat_asset_inspect', description: 'inspect candidate', risk: 'read',
      execute: async () => inspect.output
    })
    .register({
      name: 'chat_asset_render_preview', description: 'publish preview', risk: 'write',
      inputSchema: { type: 'object', properties: { candidateId: { type: 'string' }, candidateSha256: { type: 'string' }, view: { type: 'string' } }, required: ['candidateId', 'candidateSha256'] },
      execute: async () => preview.output
    })
    .register({
      name: 'chat_asset_render_evidence', description: 'verify published views', risk: 'read',
      inputSchema: { type: 'object', properties: { candidateId: { type: 'string' }, candidateSha256: { type: 'string' }, viewIds: { type: 'array' } }, required: ['candidateId', 'candidateSha256', 'viewIds'] },
      execute: async () => { evidenceCalls++; return { inputEvidence: 'verified' }; }
    });
  let turn = 0;
  const result = await runAgent({
    runId: 'prerequisite-evidence-before-raster',
    goal: 'Skapa en 3D-modell',
    registry,
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    priorMissionReceipts: [candidate, inspect],
    policy: runPolicy({ maxSteps: 3, maxToolCalls: 4 }),
    model: {
      complete: async () => ++turn === 1
        ? { kind: 'tool_calls', calls: [{ id: 'evidence-1', name: 'chat_asset_render_evidence', arguments: { candidateId: 'candidate-a', candidateSha256: 'a'.repeat(64), viewIds: ['front'] } }] }
        : { kind: 'final', text: 'Raster inputs are still missing.' }
    }
  });
  assert.equal(evidenceCalls, 0);
  assert.ok(result.receipts.some(row => row.kind === 'tool' && row.name === 'chat_asset_render_evidence' && row.status === 'blocked' && row.output?.reason === 'CAPABILITY_PREREQUISITE_MISSING'));
});

test('empty or omitted availability never advertises a recovery producer', () => {
  const request = {
    toolName: 'chat_asset_render_evidence',
    receipts: [candidate, inspect]
  };
  for (const availability of [{}, { availableTools: [] }, { availableTools: ['chat_asset_render_evidence'] }]) {
    const resolution = resolveCapabilityPrerequisites({ ...request, ...availability });
    assert.equal(resolution.status, 'blocked');
    assert.deepEqual(resolution.availableProducers, []);
    assert.equal(resolution.nextProducer, null);
    assert.equal(resolution.executionAuthorized, false);
  }
  const available = resolveCapabilityPrerequisites({
    ...request, availableTools: ['chat_asset_render_preview']
  });
  assert.equal(available.nextProducer, 'chat_asset_render_preview');
});

test('interrupted evidence execution does not recommend a new producer before reconciliation', () => {
  const resolution = resolveCapabilityPrerequisites({
    toolName: 'chat_asset_render_evidence',
    receipts: [candidate, inspect, {
      kind: 'tool', name: 'chat_asset_render_evidence', status: 'unknown'
    }],
    availableTools: tools
  });
  assert.equal(resolution.classification, 'interrupted_execution');
  assert.equal(resolution.status, 'blocked');
  assert.ok(resolution.availableProducers.includes('chat_asset_render_preview'));
  assert.equal(resolution.nextProducer, null);
  assert.equal(resolution.executionAuthorized, false);
});

test('product hints respect interrupted recovery and do not fall back to blocked producers', () => {
  const rows = [candidate, inspect, {
    kind: 'tool', name: 'chat_asset_render_evidence', status: 'unknown'
  }];
  assert.deepEqual(productPrerequisiteToolHints(rows, tools), []);
  assert.deepEqual(productPrerequisiteToolHints([candidate, inspect], tools), ['chat_asset_render_preview']);
  assert.deepEqual(productPrerequisiteToolHints([candidate, inspect], ['chat_asset_import_render']), []);
});

test('Operator can invoke the manifest verifier without an export receipt but not without a hash', async () => {
  for (const validHash of [true, false]) {
    let calls = 0, turn = 0;
    const registry = new ToolRegistry().register({
      name: 'chat_asset_import_engine_manifest', description: 'verify and import manifest', risk: 'write',
      inputSchema: { type: 'object', properties: { manifestPath: { type: 'string' }, manifestSha256: { type: 'string' } }, required: ['manifestPath', 'manifestSha256'] },
      execute: async () => { calls++; return candidate.output; }
    });
    const result = await runAgent({
      runId: 'manifest-recovery-' + validHash, goal: 'Import existing model', registry,
      authorizeTool: async () => ({ allowed: true }),
      answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
      policy: runPolicy({ maxSteps: 3, maxToolCalls: 4 }),
      model: { complete: async () => ++turn === 1
        ? { kind: 'tool_calls', calls: [{ id: 'import-1', name: 'chat_asset_import_engine_manifest', arguments: { manifestPath: 'export.json', manifestSha256: validHash ? 'a'.repeat(64) : 'invalid' } }] }
        : { kind: 'final', text: 'Import attempt completed.' } }
    });
    assert.equal(calls, validHash ? 1 : 0);
    if (!validHash) assert.ok(result.receipts.some(row => row.name === 'chat_asset_import_engine_manifest' && row.status === 'blocked'));
  }
});

test('Operator explains interrupted execution without recommending blind retries', async () => {
  let turn = 0, calls = 0, feedback = '';
  const registry = new ToolRegistry().register({
    name: 'chat_asset_render_evidence', description: 'verify views', risk: 'read',
    execute: async () => { calls++; return {}; }
  });
  await runAgent({
    runId: 'interrupted-recovery-feedback', goal: 'Verify model', registry,
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    priorMissionReceipts: [candidate, inspect, { kind: 'tool', name: 'chat_asset_render_evidence', status: 'unknown' }],
    policy: runPolicy({ maxSteps: 3, maxToolCalls: 4 }),
    model: { complete: async request => {
      if (++turn === 1) return { kind: 'tool_calls', calls: [{ id: 'verify-1', name: 'chat_asset_render_evidence', arguments: {} }] };
      feedback = JSON.stringify(request);
      return { kind: 'final', text: 'Reconciliation required.' };
    } }
  });
  assert.equal(calls, 0);
  assert.match(feedback, /Reconcile its persisted effects and exact artifact identity/);
});

test('interrupted render evidence is reconciled only by later exact verified evidence', () => {
  const input = { candidateId: candidate.output.chatAsset.assetId, candidateSha256: candidate.output.chatAsset.sha256, viewIds: [preview.output.assetId] };
  const unknown = { kind: 'tool', name: 'chat_asset_render_evidence', status: 'unknown', input };
  const verified = { kind: 'tool', name: 'chat_asset_render_evidence', status: 'ok', output: {
    inputEvidence: 'verified', model: { assetId: input.candidateId, sha256: input.candidateSha256 }, suppliedViewIds: input.viewIds
  }};
  const resolve = rows => resolveCapabilityPrerequisites({ toolName: 'chat_asset_render_evidence', arguments: input, receipts: [candidate, inspect, preview, ...rows], availableTools: tools });
  assert.equal(resolve([unknown, verified]).classification, 'ready');
  assert.equal(resolve([verified, unknown]).classification, 'interrupted_execution');
  assert.equal(resolve([unknown, { ...verified, output: { ...verified.output, suppliedViewIds: ['different'] } }]).classification, 'interrupted_execution');
  assert.equal(resolve([unknown, { ...verified, output: { ...verified.output, inputEvidence: 'unverified' } }]).classification, 'interrupted_execution');
});
