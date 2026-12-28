import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveCreativeGeometryStructure, evaluateCreativeStructureSatisfaction } from '../src/core/creative-geometry-structure.mjs';
import { verifyStructuralRequirements } from '../src/core/creative-structural-verification.mjs';
import { executeAlgorithmComposition } from '../src/core/algorithm-composition.mjs';
import { productPrerequisiteState, resolveCapabilityPrerequisites } from '../src/core/product-capability-prerequisites.mjs';
import { constructionFinishGuard } from '../src/core/construction-finish-guard.mjs';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';

const TREE_SV = 'Bygg en 3D-modell av ett gående träd: stammen delar sig nedtill i fyra rötter som fungerar som ben och står på marken, och kronan består av grenar där tre lyktor hänger fritt i tunna kedjor under grenarna. Benen ska faktiskt nå marken, lyktorna får inte gå in i grenarna, och alla delar ska sitta ihop strukturellt. Rendera en bild av resultatet och verifiera kraven.';
const TREE_EN = 'Build a 3D model of a walking tree: the trunk splits into four roots that act as legs and stand on the ground, and the crown consists of branches with three lanterns hanging freely on thin chains under the branches. The legs must reach the ground, the lanterns must not intersect the branches, and all parts must stay connected. Render an image of the result and verify the requirements.';
const MECHANICAL = 'Build a previously unseen hinge carriage: a steel base, two hinged arms, three mounting pins, the arms must stay above the base, and the pins must not intersect the arms.';
const ORGANIC = 'Build a branching lumen plant: one hollow stem, five curved limbs, the limbs must stay connected to the stem, and a slow swaying motion of the stem.';

test('Swedish and English walking-tree briefs keep the same structural counts and relations', () => {
  const sv = deriveCreativeGeometryStructure(TREE_SV);
  const en = deriveCreativeGeometryStructure(TREE_EN);
  assert.equal(sv.parts.find(part => part.role === 'rött' || part.aliases?.includes('rötter'))?.count ?? sv.parts.find(part => part.count === 4)?.count, 4);
  assert.equal(en.parts.find(part => part.role === 'root')?.count, 4);
  assert.equal(sv.parts.find(part => part.role === 'lykt')?.count, 3);
  assert.equal(en.parts.find(part => part.role === 'lantern')?.count, 3);
  assert.equal(sv.relations.some(item => item.kind === 'ground_contact'), true);
  assert.equal(en.relations.some(item => item.kind === 'ground_contact'), true);
  assert.equal(sv.relations.some(item => item.kind === 'non_penetration'), true);
  assert.equal(en.relations.some(item => item.kind === 'connected'), true);
  assert.equal(sv.recipeUsed, false);
  assert.equal(en.recipeUsed, false);
});

test('unknown mechanical and organic briefs become structured requirements without a catalog role', () => {
  const mechanical = deriveCreativeGeometryStructure(MECHANICAL);
  const organic = deriveCreativeGeometryStructure(ORGANIC);
  assert.equal(mechanical.parts.some(part => part.role === 'pin' && part.count === 3), true);
  assert.equal(mechanical.parts.some(part => part.role === 'arm' && part.count === 2), true);
  assert.equal(organic.parts.some(part => part.role === 'limb' && part.count === 5), true);
  assert.equal(organic.needs.animation, true);
  assert.equal(mechanical.parts.some(part => part.role === 'stilt' || part.role === 'hull'), false);
});

test('repair draft receipts count as a stored candidate for preview prerequisites', () => {
  const receipts = [
    { kind: 'tool', name: 'chat_asset_compile_graph', status: 'failed', output: { reason: 'TOOL_ARGUMENTS_INVALID' } },
    { kind: 'tool', name: 'chat_asset_repair_draft', status: 'ok', output: { status: 'candidate_stored', chatAsset: { assetId: 'candidate-1', sha256: 'a'.repeat(64), path: 'public/assets/candidate-1.glb' } } }
  ];
  assert.equal(productPrerequisiteState(receipts).candidate.assetId, 'candidate-1');
  const resolution = resolveCapabilityPrerequisites({
    toolName: 'chat_asset_render_preview',
    arguments: { candidateId: 'candidate-1', candidateSha256: 'a'.repeat(64) },
    receipts,
    availableTools: ['chat_asset_compile_graph', 'chat_asset_repair_draft', 'chat_asset_render_preview']
  });
  assert.equal(resolution.status, 'ready');
});

test('negative geometry controls fail or stay unverified', () => {
  const loose = verifyStructuralRequirements({
    requirements: TREE_EN,
    observation: {
      sceneDigest: 'd'.repeat(64),
      objects: [
        { name: 'Trunk', type: 'MESH', worldLocation: [0, 0, 1], bounds: { min: [-0.1, -0.1, 0.4], max: [0.1, 0.1, 1.4], size: [0.2, 0.2, 1] }, vertices: 12 },
        { name: 'RootA', type: 'MESH', worldLocation: [2, 0, 1], bounds: { min: [1.9, -0.1, 0.8], max: [2.1, 0.1, 1.2], size: [0.2, 0.2, 0.4] }, vertices: 12 }
      ],
      geometryMeasurements: {
        status: 'measured',
        pairs: [{ kind: 'ground_contact', subject: 'RootA', object: 'ground', contact: false, gap: 0.8 }],
        connected: { status: 'measured', connected: false, gaps: [{ a: 'Trunk', b: 'RootA', distance: 1.8 }] }
      }
    }
  });
  assert.notEqual(loose.status, 'passed');

  const wrongCount = verifyStructuralRequirements({
    requirements: 'four roots',
    observation: {
      objects: [
        { name: 'RootA', type: 'MESH', semanticId: 'root', worldLocation: [0, 0, 0], vertices: 8 },
        { name: 'RootB', type: 'MESH', semanticId: 'root', worldLocation: [0.2, 0, 0], vertices: 8 }
      ]
    }
  });
  assert.equal(wrongCount.status, 'failed');

  const fakeName = verifyStructuralRequirements({
    requirements: 'three lanterns',
    observation: {
      objects: [{ name: 'LanternProxy', type: 'MESH', semanticId: 'decoy', worldLocation: [0, 0, 1], vertices: 8 }]
    }
  });
  assert.equal(fakeName.missing.includes('lantern'), true);

  const stale = evaluateCreativeStructureSatisfaction({
    requirements: TREE_EN,
    glbSha256: 'a'.repeat(64),
    observation: { glbSha256: 'b'.repeat(64), objects: [], sceneDigest: 'c'.repeat(64) }
  });
  assert.equal(stale.status, 'not_run');

  const unknown = verifyStructuralRequirements({
    requirements: {
      sourceText: 'a custom constraint',
      parts: [{ name: 'bracket', count: 1, countMode: 'exact' }],
      constraints: [{ kind: 'magnetic_latch', subject: 'bracket', relation: 'latched', object: null }]
    },
    observation: { objects: [{ name: 'Bracket', type: 'MESH', semanticId: 'bracket', worldLocation: [0, 0, 0], vertices: 8 }] }
  });
  assert.equal(unknown.status, 'unsupported');
});

test('algorithm composition carries outputs between executed steps and does not treat compatibility as verification', async () => {
  const executed = await executeAlgorithmComposition({
    steps: [
      { algorithmId: 'make_mesh', input: { name: 'Stem' } },
      { algorithmId: 'measure', input: {} }
    ],
    runStep: async step => {
      if (step.algorithmId === 'make_mesh') return { status: 'ok', mesh: step.input.name };
      return { status: 'ok', measured: step.input.mesh === 'Stem' };
    }
  });
  assert.equal(executed.status, 'executed');
  assert.equal(executed.carried.mesh, 'Stem');
  assert.equal(executed.carried.measured, true);
  assert.equal(executed.verification, 'not_run');
});

test('algorithm composition refuses non-approved step statuses and invalid outputs', async () => {
  for (const status of ['blocked', 'not_run', 'partial', 'unsupported', 'failed']) {
    const executed = await executeAlgorithmComposition({
      steps: [{ algorithmId: 'make_mesh' }, { algorithmId: 'measure' }],
      runStep: async () => ({ status, mesh: 'Stem' })
    });
    assert.notEqual(executed.status, 'executed');
    assert.equal(executed.receipts.length, 1);
    assert.equal(executed.verification, 'not_run');
  }
  const missing = await executeAlgorithmComposition({
    steps: [{ algorithmId: 'make_mesh' }],
    runStep: async () => null
  });
  assert.equal(missing.reason, 'COMPOSITION_OUTPUT_MISSING');
  const schema = await executeAlgorithmComposition({
    steps: [{
      algorithmId: 'make_mesh',
      contract: { outputSchema: { type: 'object', required: ['mesh'], properties: { mesh: { type: 'string' } } } }
    }],
    runStep: async () => ({ status: 'ok', count: 1 })
  });
  assert.equal(schema.reason, 'COMPOSITION_OUTPUT_SCHEMA_INVALID');
  const timeout = await executeAlgorithmComposition({
    steps: [{ algorithmId: 'make_mesh' }],
    runStep: async () => ({ status: 'timeout', timedOut: true })
  });
  assert.equal(timeout.reason, 'COMPOSITION_TIMEOUT');
  const stale = await executeAlgorithmComposition({
    steps: [{ algorithmId: 'measure' }],
    workspaceRevision: 4,
    runStep: async () => ({ status: 'ok', workspaceRevision: 3 })
  });
  assert.equal(stale.reason, 'COMPOSITION_WORKSPACE_REVISION_STALE');
  const budget = await executeAlgorithmComposition({
    steps: [{ algorithmId: 'make_mesh' }],
    remainingBudgetUsd: 0,
    runStep: async () => ({ status: 'ok' })
  });
  assert.equal(budget.status, 'blocked');
});

test('a stored walking-tree candidate cannot finish while render and structure are unverified', () => {
  const stored = {
    kind: 'tool', name: 'chat_asset_repair_draft', status: 'ok',
    output: { status: 'candidate_stored', chatAsset: { assetId: 'candidate-tree', sha256: 'a'.repeat(64) } }
  };
  const guard = constructionFinishGuard([stored], { goal: TREE_SV, available: true });
  assert.equal(['MODEL_INSPECTION_INCOMPLETE', 'MODEL_STRUCTURE_EVIDENCE_INCOMPLETE', 'MODEL_VISUAL_EVIDENCE_INCOMPLETE'].includes(guard.reason), true);
});

function chatStub() {
  const journalRows = new Map();
  return {
    async authorizeProjectAccess({ projectKey }) { return { authorized: projectKey === 'b'.repeat(64) }; },
    async appendJournalEntry({ key, value }) { journalRows.set(key, structuredClone(value)); },
    async listJournalEntries({ prefix }) { return [...journalRows.entries()].filter(([key]) => key.startsWith(prefix)).map(([, value]) => structuredClone(value)); },
    async getAgentIdempotency() { return null; },
    async createAgentIdempotency() {},
    async updateAgentIdempotency() {},
    async getAgentCheckpoint() { return null; },
    async saveAgentCheckpoint() { return { saved: true, version: 1 }; },
    async clearAgentCheckpoint() { return { cleared: true }; },
    async appendMissionEvent(command) { return { created: true, event: { seq: 1 }, mission: { missionId: command.missionId, state: 'accepted' } }; },
    async getMission(query) { return { missionId: query.missionId, state: 'accepted' }; },
    async listMissionEvents() { return []; },
    async claimMissionRun() { return { claimed: true, generation: 1, leaseExpiresAt: new Date(Date.now() + 300_000).toISOString() }; },
    async heartbeatMissionRun() { return { renewed: true }; },
    async assertMissionRunFence() { return { valid: true, generation: 1 }; },
    async settleMissionRun() { return { settled: true }; },
    async reserveMissionModelCost(input) { return { reserved: true, duplicate: false, budget: { budgetMicroUsd: 1_000_000, spentMicroUsd: 0, reservedMicroUsd: input.amountMicroUsd, remainingMicroUsd: 1_000_000 } }; },
    async settleMissionModelCost() { return { settled: true, duplicate: false }; },
    async getMissionRunLease() { return null; },
    async listWorkspaceFiles() { return []; },
    async getWorkspaceSnapshot() { return { revision: 1, fileCount: 0, files: [] }; },
    async getWorkspaceRevision() { return 1; },
    async listProjectAssets() { return []; },
    async getGameAssetBudget() { return { budgetUsd: 2, spentUsd: 0, reservedUsd: 0, remainingUsd: 2 }; }
  };
}

test('api chat offers Blender construction tools and does not complete an unverified tree', async () => {
  const originalFetch = globalThis.fetch;
  const offered = [];
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes('api.x.ai')) return originalFetch(url, init);
    const body = JSON.parse(init.body);
    offered.push(...(body.tools ?? []).map(tool => tool.name ?? tool.function?.name).filter(Boolean));
    return new Response('data: ' + JSON.stringify({
      type: 'response.completed',
      response: {
        model: 'fixture',
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'The walking tree is stored and verified.' }] }]
      }
    }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  try {
    const stub = chatStub();
    const response = await handleRepairControlRequest(new Request('https://repair.example/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.44', 'x-nyaninja-project-key': 'b'.repeat(64) },
      body: JSON.stringify({
        clientMessageId: 'geometry-closure-tree-sv',
        missionId: 'geometry-closure-mission-sv',
        projectId: 'e'.repeat(32),
        message: TREE_SV,
        history: [],
        webSearch: false,
        stream: true
      })
    }), {
      XAI_API_KEY: 'xai-test-secret',
      RECEIPT_SIGNING_KEY_CONFIGURED: true,
      REPAIR_COORDINATOR: { getByName() { return stub; } },
      NYANINJA_EXECUTION: { getByName() { return { async observeComputer() { return { blenderAvailable: false, compatibility: { compatible: false, reason: 'EXECUTION_CAPABILITY_MISSING' } }; } }; } }
    });
    const stream = await response.text();
    assert.equal(response.status, 200, stream.slice(0, 500));
    assert.equal(offered.includes('application_discover'), true, offered.join(','));
    assert.equal(offered.includes('application_invoke'), true, offered.join(','));
    assert.match(stream, /"status":"(blocked|failed)"/);
    assert.doesNotMatch(stream, /walking tree is stored and verified[\s\S]*"status":"completed"/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
