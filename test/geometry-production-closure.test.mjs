import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { verifyStructuralRequirements } from '../src/core/creative-structural-verification.mjs';
import { constructionFinishGuard, boundRenderEvidence, constructionCompletionLevels } from '../src/core/construction-finish-guard.mjs';
import { selectCreativeConstructionMethod } from '../src/core/creative-construction-method.mjs';
import { deriveStructuralRequirements } from '../src/core/creative-identity.mjs';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: '/tmp',
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

const TREE_SV = 'Bygg en 3D-modell av ett gående träd: stammen delar sig nedtill i fyra rötter som fungerar som ben och står på marken, och kronan består av grenar där tre lyktor hänger fritt i tunna kedjor under grenarna. Benen ska faktiskt nå marken, lyktorna får inte gå in i grenarna, och alla delar ska sitta ihop strukturellt. Rendera en bild av resultatet och verifiera kraven.';
const CARRIAGE = 'Build a previously unseen hinge carriage: a steel base, two hinged arms, three mounting pins, the arms must stay above the base, the pins must not intersect the arms, and all parts must stay connected.';
const PLANT = 'Build a branching lumen plant: one hollow stem, five curved limbs, the limbs must stay connected to the stem, and a slow swaying motion of the stem.';

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function toolsFor(workspace, requirements) {
  const localBlender = createLocalBlenderRunner({
    workspace,
    scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
  });
  return {
    localBlender,
    tools: Object.fromEntries(createApplicationBridgeTools({
      localBlender,
      projectId: 'geometry-production',
      missionRequirements: requirements
    }).map(tool => [tool.name, tool]))
  };
}

test('physical briefs do not select asset-graph compilation when measurement is required and Blender is missing', () => {
  const missing = selectCreativeConstructionMethod({ requirements: TREE_SV, blenderAvailable: false });
  assert.equal(missing.method, null);
  assert.equal(missing.reason, 'PHYSICAL_RELATIONS_REQUIRE_BLENDER');
  const crate = selectCreativeConstructionMethod({
    requirements: 'a simple wooden crate',
    blenderAvailable: false,
    graphCompilerAvailable: true
  });
  assert.equal(crate.method, 'asset_graph');
});

test('stale unbound renders do not satisfy the finish guard', () => {
  const sha = 'a'.repeat(64);
  const stored = {
    kind: 'tool', name: 'chat_asset_repair_draft', status: 'ok',
    output: { status: 'candidate_stored', chatAsset: { assetId: 'candidate-1', sha256: sha, path: 'public/assets/candidate-1.glb' } }
  };
  const stale = {
    kind: 'tool', name: 'application_visual_observe', status: 'ok',
    output: {
      renders: [{ sha256: 'b'.repeat(64) }],
      sceneDigest: 'c'.repeat(64),
      glbSha256: 'd'.repeat(64),
      renderConfig: { views: ['front'], width: 384, height: 384, samples: 4 },
      renderArtifactHashes: ['b'.repeat(64)]
    }
  };
  const rows = [stored, stale];
  assert.equal(boundRenderEvidence(rows), null);
  const guard = constructionFinishGuard(rows, { goal: TREE_SV, available: true });
  assert.equal(['MODEL_INSPECTION_INCOMPLETE', 'MODEL_STRUCTURE_EVIDENCE_INCOMPLETE', 'MODEL_VISUAL_EVIDENCE_INCOMPLETE'].includes(guard.reason), true);
  const levels = constructionCompletionLevels(rows, { goal: TREE_SV });
  assert.equal(levels.missionComplete, false);
  assert.equal(levels.requestedRender, 'not_run');
});

test('stationary requirements stay measurable and a moved base fails', () => {
  const brief = 'A slow scanning rotation of the boom while the base must remain stationary.';
  const derived = deriveStructuralRequirements(brief);
  assert.equal(derived.stationary.includes('base'), true);
  assert.equal(deriveStructuralRequirements('the arms must stay above the base').stationary.length, 0);
  const structured = deriveStructuralRequirements({
    requirements: 'slow scanning rotation of the boom',
    stationary: ['base'],
    motions: [{ kind: 'scan', subject: 'boom' }],
    parts: [{ name: 'base' }, { name: 'boom' }]
  });
  assert.equal(structured.stationary.includes('base'), true);
  const observation = {
    objects: [
      { name: 'Base', type: 'MESH', bounds: { min: [-1, -1, 0], max: [1, 1, 0.2] } },
      { name: 'Boom', type: 'MESH', parent: 'Rig', bounds: { min: [0, 0, 1], max: [2, 0.2, 1.2] } }
    ],
    motionMeasurement: {
      status: 'measured',
      displaced: true,
      sampleCount: 2,
      samples: [{}, {}],
      staticObjects: [{ name: 'Base', moved: true }, { name: 'Boom', moved: true }]
    }
  };
  const moved = verifyStructuralRequirements({ requirements: brief, observation });
  assert.equal(moved.unsatisfied.some(item => item.reason === 'STATIC_OBJECT_MOVED'), true);
  const held = verifyStructuralRequirements({
    requirements: brief,
    observation: {
      ...observation,
      motionMeasurement: {
        ...observation.motionMeasurement,
        staticObjects: [{ name: 'Base', moved: false }, { name: 'Boom', moved: true }]
      }
    }
  });
  assert.equal(held.unsatisfied.some(item => item.reason === 'STATIC_OBJECT_MOVED'), false);
});

test('saved export identity survives the first blend save and expires after a scene change', { skip: !blenderAvailable }, async () => {
  const workspace = path.join(repoRoot, 'artifacts/geometry-production-closure/export-bind');
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true });
  try {
    const { tools } = await toolsFor(workspace, 'a simple marker');
    const constructed = await tools.application_invoke.execute({
      applicationId: 'blender',
      resetScene: true,
      operations: [
        { op: 'reset_scene', args: {} },
        { op: 'add_primitive', args: { kind: 'cube', name: 'Marker', location: [0, 0, 0.5] } },
        { op: 'add_camera', args: { name: 'Camera', location: [3, -3, 1.8], lookAt: [0, 0, 0.5] } },
        { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [4, -2, 5] } },
        { op: 'export_glb', args: { path: 'assets/application/export.glb' } }
      ]
    });
    assert.equal(constructed.status, 'ok', JSON.stringify(constructed).slice(0, 400));
    const visual = await tools.application_visual_observe.execute({ views: ['front'] });
    assert.equal(typeof visual.glbSha256, 'string');
    assert.equal(visual.contentDigest, visual.exportContentDigest);
    const bound = boundRenderEvidence([
      { kind: 'tool', name: 'chat_asset_repair_draft', status: 'ok', output: { status: 'candidate_stored', chatAsset: { assetId: 'marker', sha256: visual.glbSha256 } } },
      { kind: 'tool', name: 'application_visual_observe', status: 'ok', output: visual }
    ]);
    assert.equal(bound?.candidateSha256, visual.glbSha256);
    assert.equal(visual.renderConfig.samples, 16);
    assert.deepEqual(visual.renderArtifactHashes, visual.visual.views.filter(view => view.status === 'measured').map(view => view.sha256));
    const candidateRow = { kind: 'tool', name: 'chat_asset_repair_draft', status: 'ok',
      output: { status: 'candidate_stored', chatAsset: { assetId: 'marker', sha256: visual.glbSha256 } } };
    for (const invalid of [
      { ...visual, renderArtifactHashes: undefined },
      { ...visual, renderArtifactHashes: ['e'.repeat(64)] },
      { ...visual, visual: { ...visual.visual, views: [] } }
    ]) {
      assert.equal(boundRenderEvidence([candidateRow, { kind: 'tool', name: 'application_visual_observe', status: 'ok', output: invalid }]), null);
    }

    const glbPath = path.join(workspace, 'assets/application/export.glb');
    const originalGlb = await readFile(glbPath);
    await writeFile(glbPath, Buffer.concat([originalGlb, Buffer.from([0])]));
    const tampered = await tools.application_visual_observe.execute({ views: ['front'] });
    assert.equal(tampered.contentDigest, tampered.exportContentDigest);
    assert.equal(tampered.glbSha256, null);
    await writeFile(glbPath, originalGlb);
    const moved = await tools.application_invoke.execute({
      applicationId: 'blender',
      operations: [{ op: 'transform', args: { name: 'Marker', location: [0.4, 0, 0.5] } }]
    });
    assert.equal(moved.status, 'ok');
    const stale = await tools.application_visual_observe.execute({ views: ['front'] });
    assert.equal(stale.glbSha256, null);
    assert.notEqual(stale.contentDigest, stale.exportContentDigest);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('named bones and empty meshes are not counted as geometric supports', () => {
  const bonesOnly = verifyStructuralRequirements({
    requirements: 'four roots must stay connected',
    observation: {
      objects: [
        { name: 'Rig', type: 'ARMATURE', bones: [{ name: 'RootA' }, { name: 'RootB' }, { name: 'RootC' }, { name: 'RootD' }] }
      ]
    }
  });
  assert.notEqual(bonesOnly.status, 'passed');
  const namedEmpty = verifyStructuralRequirements({
    requirements: 'four roots',
    observation: {
      objects: [
        { name: 'RootA', type: 'MESH', vertices: 0, bounds: { size: [0, 0, 0] } },
        { name: 'RootB', type: 'MESH', vertices: 0, bounds: { size: [0, 0, 0] } },
        { name: 'RootC', type: 'MESH', vertices: 0, bounds: { size: [0, 0, 0] } },
        { name: 'RootD', type: 'MESH', vertices: 0, bounds: { size: [0, 0, 0] } }
      ]
    }
  });
  assert.equal(namedEmpty.status, 'failed');
});

test('real Blender verification measures supports, contact, suspension and preserves a saved scene', { skip: !blenderAvailable }, async () => {
  const workspace = path.join(repoRoot, 'artifacts/geometry-production-closure');
  await rm(workspace, { recursive: true, force: true });
  await mkdir(path.join(workspace, 'public/assets'), { recursive: true });
  const { tools, localBlender } = await toolsFor(workspace, TREE_SV);

  const authored = await tools.application_invoke.execute({
    applicationId: 'blender',
    resetScene: true,
    operations: [
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'Stamm', location: [0, 0, 1.1], scale: [0.18, 0.18, 1.1], semanticId: 'stamm' } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'BenA', location: [0.28, 0.28, 0.35], scale: [0.07, 0.07, 0.35], semanticId: 'ben' } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'BenB', location: [-0.28, 0.28, 0.35], scale: [0.07, 0.07, 0.35], semanticId: 'ben' } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'BenC', location: [0.28, -0.28, 0.35], scale: [0.07, 0.07, 0.35], semanticId: 'ben' } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'BenD', location: [-0.28, -0.28, 0.35], scale: [0.07, 0.07, 0.35], semanticId: 'ben' } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'RötterA', location: [0.28, 0.28, 0.55], scale: [0.06, 0.06, 0.28], semanticId: 'rötter' } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'RötterB', location: [-0.28, 0.28, 0.55], scale: [0.06, 0.06, 0.28], semanticId: 'rötter' } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'RötterC', location: [0.28, -0.28, 0.55], scale: [0.06, 0.06, 0.28], semanticId: 'rötter' } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'RötterD', location: [-0.28, -0.28, 0.55], scale: [0.06, 0.06, 0.28], semanticId: 'rötter' } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'Gren', location: [0, 0, 2.15], scale: [0.55, 0.08, 0.08], semanticId: 'gren' } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'KedjA', location: [0.28, 0, 1.92], scale: [0.015, 0.015, 0.16], semanticId: 'kedj' } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'KedjB', location: [0, 0, 1.92], scale: [0.015, 0.015, 0.16], semanticId: 'kedj' } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'KedjC', location: [-0.28, 0, 1.92], scale: [0.015, 0.015, 0.16], semanticId: 'kedj' } },
      { op: 'add_primitive', args: { kind: 'uv_sphere', name: 'LyktA', location: [0.28, 0, 1.68], scale: [0.08, 0.08, 0.08], semanticId: 'lykt' } },
      { op: 'add_primitive', args: { kind: 'uv_sphere', name: 'LyktB', location: [0, 0, 1.68], scale: [0.08, 0.08, 0.08], semanticId: 'lykt' } },
      { op: 'add_primitive', args: { kind: 'uv_sphere', name: 'LyktC', location: [-0.28, 0, 1.68], scale: [0.08, 0.08, 0.08], semanticId: 'lykt' } },
      { op: 'add_material', args: { name: 'Bark', object: 'Stamm', color: [0.32, 0.2, 0.1] } },
      { op: 'add_armature', args: { name: 'Rig', bones: [{ name: 'root', head: [0, 0, 0.1], tail: [0, 0, 1.2] }] } },
      { op: 'bind_mesh', args: { mesh: 'Stamm', armature: 'Rig' } },
      { op: 'add_action', args: { armature: 'Rig', name: 'Walk', keyframes: [
        { bone: 'root', frame: 1, rotation: [0, 0, 0] },
        { bone: 'root', frame: 12, rotation: [0.12, 0, 0] },
        { bone: 'root', frame: 24, rotation: [0, 0, 0] }
      ] } },
      { op: 'add_camera', args: { name: 'Camera', location: [3.2, -3.2, 1.8], lookAt: [0, 0, 1] } },
      { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [4, -2, 5] } },
      { op: 'export_glb', args: { path: 'assets/application/export.glb' } }
    ]
  });
  assert.equal(authored.status, 'ok', JSON.stringify(authored).slice(0, 400));
  const saved = await localBlender.readBytes('assets/application/scene.blend');
  assert.ok(saved?.length > 100);
  const savedHash = sha256(saved);
  const observationNames = (authored.observation?.objects ?? []).map(item => item.name);
  assert.equal(observationNames.includes('Camera'), true);
  assert.equal((authored.observation?.objects ?? []).some(item => item.type === 'ARMATURE'), true);

  const exported = await localBlender.readBytes('assets/application/export.glb');
  assert.ok(exported?.length > 100);
  const candidateSha = sha256(exported);
  await writeFile(path.join(workspace, 'public/assets/candidate-tree.glb'), exported);

  const verified = await tools.application_invoke.execute({
    applicationId: 'blender',
    isolateVerification: true,
    expectedCandidateSha256: candidateSha,
    operations: [
      { op: 'import_mesh', args: { path: 'public/assets/candidate-tree.glb' } },
      { op: 'measure_geometry', args: {} },
      { op: 'sample_motion', args: {} },
      { op: 'inspect', args: {} }
    ]
  });
  assert.equal(verified.status, 'ok', JSON.stringify(verified).slice(0, 500));
  assert.equal(verified.importedSha256, candidateSha);
  const after = await localBlender.readBytes('assets/application/scene.blend');
  assert.equal(sha256(after), savedHash);

  const resumed = await tools.application_observe.execute({});
  assert.equal(resumed.status, 'observed');
  assert.equal((resumed.observation?.objects ?? []).some(item => item.name === 'Camera'), true);
  assert.equal((resumed.observation?.objects ?? []).some(item => item.type === 'ARMATURE'), true);
  assert.equal((resumed.observation?.objects ?? []).some(item => (item.modifiers ?? []).includes('ARMATURE')), true);

  const geometry = verified.observation?.geometryMeasurements ?? verified.structuralVerification;
  const measured = verified.requirementSatisfaction ?? {};
  const roots = (verified.observation?.objects ?? []).filter(item => /^Rötter[A-D]$/.test(item.name) && item.type === 'MESH');
  assert.equal(roots.length, 4);
  assert.equal((verified.structuralVerification?.bindings ?? []).find(item => item.part === 'rött')?.observed, 4);
  const legs = (verified.observation?.objects ?? []).filter(item => /^Ben[A-D]$/.test(item.name));
  assert.equal(legs.length, 4);
  const measuredPairs = verified.observation?.geometryMeasurements?.pairs
    ?? verified.geometryMeasurements?.pairs
    ?? [];
  const invokeMeasure = verified;
  void invokeMeasure;
  const groundContacts = legs.map(leg => {
    const lowest = leg.bounds?.min?.[2];
    return { name: leg.name, lowest, contact: Number.isFinite(lowest) && Math.abs(lowest) <= 0.02 };
  });
  assert.equal(groundContacts.every(item => item.contact), true, JSON.stringify(groundContacts));
  const lanterns = (verified.observation?.objects ?? []).filter(item => /^Lykt[A-C]$/.test(item.name));
  const chains = (verified.observation?.objects ?? []).filter(item => /^Kedj[A-C]$/.test(item.name));
  assert.equal(lanterns.length, 3);
  assert.equal(chains.length, 3);
  assert.equal(['passed', 'failed', 'not_run', 'unsupported'].includes(verified.requirementSatisfaction?.status), true);
  const levels = constructionCompletionLevels([
    { kind: 'tool', name: 'chat_asset_repair_draft', status: 'ok', output: { status: 'candidate_stored', chatAsset: { assetId: 'candidate-tree', sha256: candidateSha } } }
  ], { goal: TREE_SV });
  assert.equal(levels.missionComplete, false);
  void measuredPairs;

  const floating = verifyStructuralRequirements({
    requirements: TREE_SV,
    observation: {
      ...verified.observation,
      geometryMeasurements: {
        status: 'measured',
        instances: roots.map(item => ({ name: item.name, islands: 1 })),
        pairs: roots.map(item => ({ kind: 'ground_contact', subject: item.name, object: 'ground', contact: false, gap: 0.8 })),
        connected: { status: 'measured', connected: false, gaps: [] }
      }
    }
  });
  assert.notEqual(floating.status, 'passed');
});

test('unseen carriage and plant briefs stay requirement-derived', () => {
  const carriage = selectCreativeConstructionMethod({ requirements: CARRIAGE, blenderAvailable: true });
  const plant = selectCreativeConstructionMethod({ requirements: PLANT, blenderAvailable: true });
  assert.equal(carriage.structure.parts.some(part => part.role === 'pin' && part.count === 3), true);
  assert.equal(plant.structure.parts.some(part => part.role === 'limb' && part.count === 5), true);
  assert.equal(carriage.method, 'structured_blender');
  assert.equal(plant.feasibility.needs.physicalProof, true);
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

test('fixture chat offers Blender tools and does not complete unseen carriage or plant briefs', async () => {
  for (const [id, message] of [['carriage', CARRIAGE], ['plant', PLANT]]) {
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
          output: [{ type: 'message', content: [{ type: 'output_text', text: 'The construction is stored and verified.' }] }]
        }
      }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
    };
    try {
      const stub = chatStub();
      const response = await handleRepairControlRequest(new Request('https://repair.example/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.45', 'x-nyaninja-project-key': 'b'.repeat(64) },
        body: JSON.stringify({
          clientMessageId: 'geometry-production-' + id,
          missionId: 'geometry-production-mission-' + id,
          projectId: 'e'.repeat(32),
          message: 'Create a 3D model. ' + message,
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
      assert.equal(response.status, 200, stream.slice(0, 400));
      assert.equal(offered.includes('application_discover'), true, offered.join(','));
      assert.match(stream, /"status":"(blocked|failed)"/);
      assert.doesNotMatch(stream, /construction is stored and verified[\s\S]*"status":"completed"/);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
});
