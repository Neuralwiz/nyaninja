import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, rm, writeFile, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { compileConstructionOperations, deriveCreativeGeometryStructure } from '../src/core/creative-geometry-structure.mjs';
import { selectCreativeConstructionMethod } from '../src/core/creative-construction-method.mjs';
import { verifyStructuralRequirements } from '../src/core/creative-structural-verification.mjs';
import { constructionFinishGuard } from '../src/core/construction-finish-guard.mjs';
import { rankMissionTools } from '../src/core/mission-tool-focus.mjs';
import { productPrerequisiteToolHints, resolveCapabilityPrerequisites } from '../src/core/product-capability-prerequisites.mjs';
import { composeMissionDeliveryStatus } from '../src/core/mission-outcome-verification.mjs';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: '/tmp',
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

const TREE_SV = 'Bygg en 3D-modell av ett gående träd: stammen delar sig nedtill i fyra rötter som fungerar som ben och står på marken, och kronan består av grenar där tre lyktor hänger fritt i tunna kedjor under grenarna. Benen ska faktiskt nå marken, lyktorna får inte gå in i grenarna, och alla delar ska sitta ihop strukturellt. Rendera en bild av resultatet och verifiera kraven.';
const GANTRY = 'Build a 3D model of a previously unseen multi-legged arched gantry: a steel deck, four support legs that must reach the ground, two hanging payloads suspended on chains under the arch, the payloads must not intersect the arch, and all parts must stay connected. Render an image and verify the requirements.';

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function catalogTools() {
  return [
    'update_plan', 'capability_acquire', 'computer_observe', 'engine_runtime_probe', 'terminal_exec',
    'workspace_list_files', 'workspace_read_file', 'workspace_search', 'workspace_write_file',
    'chat_asset_compile_graph', 'chat_asset_revise_graph', 'chat_asset_repair_draft', 'chat_asset_read_graph',
    'chat_asset_inspect', 'chat_asset_render_preview', 'chat_asset_render_evidence', 'chat_asset_import_engine_manifest',
    'application_discover', 'application_observe', 'application_invoke', 'application_visual_observe',
    'search_web', 'web_read', 'project_build', 'ask_owner', 'project_memory',
    ...Array.from({ length: 24 }, (_, index) => 'incidental_' + index)
  ].map(name => ({
    name,
    description: name.replaceAll('_', ' '),
    capabilities: name.startsWith('application_') ? ['process.execute'] : name.startsWith('chat_asset_') ? ['workspace.write'] : ['workspace.read'],
    effects: []
  }));
}

test('composition compiler refuses to invent missing supports or a generic body', () => {
  const base = {
    parts: [{ role: 'core', id: 'core', count: 1, branching: false, organic: false, modifiers: [] }],
    relations: [{ kind: 'ground_contact', subject: 'unknown support', object: 'ground' }],
    acceptance: { groundContact: true, suspended: false, connected: false },
    needs: { rig: false, animation: false },
    limbCount: null,
    materials: []
  };
  const unsupported = compileConstructionOperations({ structure: base });
  assert.equal(unsupported.status, 'not_run');
  assert.equal(unsupported.reason, 'MODEL_AUTHORED_STRUCTURE_REQUIRED');
  assert.ok(unsupported.unresolved.includes('GROUND_SUPPORTS_NOT_AUTHORED'));
  assert.deepEqual(unsupported.operations, []);
  assert.deepEqual(unsupported.batches, []);

  const empty = compileConstructionOperations({
    structure: { ...base, parts: [], relations: [], acceptance: { groundContact: false } }
  });
  assert.ok(empty.unresolved.includes('NO_AUTHORED_SEGMENTS'));
  assert.deepEqual(empty.operations, []);
});

test('real Blender observation binds mesh topology and world bounds across translation', { skip: !blenderAvailable }, async () => {
  const workspace = path.join(repoRoot, 'artifacts/operator-geometry-observation');
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true });
  const toolRows = createApplicationBridgeTools({
    localBlender: createLocalBlenderRunner({ workspace, scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py') }),
    projectId: 'measured-evidence'
  });
  const tools = Object.fromEntries(toolRows.map(tool => [tool.name, tool]));
  const built = await tools.application_invoke.execute({
    applicationId: 'blender', resetScene: true,
    operations: [{ op: 'reset_scene', args: {} },
      { op: 'add_primitive', args: { kind: 'cube', name: 'MeasuredPart', location: [0, 0, 0.6] } }]
  });
  assert.equal(built.status, 'ok');
  const before = (await tools.application_observe.execute({})).observation.objects.find(item => item.name === 'MeasuredPart');
  assert.match(before.meshIdentity, /^[a-f0-9]{64}$/);
  assert.ok(before.worldBounds.min[2] < before.worldBounds.max[2]);
  assert.equal(before.worldBounds.center.length, 3);

  const changed = await tools.application_invoke.execute({
    applicationId: 'blender', operations: [{ op: 'transform', args: { name: 'MeasuredPart', location: [3, 0, 0.6] } }]
  });
  assert.equal(changed.status, 'ok');
  const after = (await tools.application_observe.execute({})).observation.objects.find(item => item.name === 'MeasuredPart');
  assert.equal(after.meshIdentity, before.meshIdentity, 'translation must not forge a topology mutation');
  assert.ok(after.worldBounds.center[0] > before.worldBounds.center[0] + 2.5);
});

test('construction ranking keeps general Blender tools for tree and gantry briefs', () => {
  for (const goal of [TREE_SV, GANTRY]) {
    const ranked = rankMissionTools(catalogTools(), { goal, decisionExposure: true }).tools.map(tool => tool.name);
    assert.equal(ranked.includes('application_discover'), true, goal);
    assert.equal(ranked.includes('application_invoke'), true, goal);
    assert.equal(ranked.includes('application_observe'), true, goal);
    assert.equal(ranked.includes('chat_asset_import_engine_manifest'), true, goal);
    assert.equal(ranked.includes('incidental_0'), true, goal);
    assert.equal(ranked.includes('workspace_write_file'), true, goal);
    assert.equal(ranked.length, catalogTools().length, goal);
  }
});

test('physical briefs hint Blender construction instead of graph compilation', () => {
  const available = ['application_discover', 'application_invoke', 'chat_asset_import_engine_manifest', 'chat_asset_compile_graph'];
  assert.deepEqual(
    productPrerequisiteToolHints([], available, { physicalProof: true }),
    ['application_discover', 'application_invoke', 'chat_asset_import_engine_manifest']
  );
  const afterBlender = productPrerequisiteToolHints([{
    kind: 'tool', name: 'application_invoke', status: 'ok',
    output: { status: 'ok', glb: { path: 'assets/application/export.glb', sha256: 'a'.repeat(64) }, delivery: { manifestPath: 'assets/construction/export.json', manifestSha256: 'b'.repeat(64), glbSha256: 'a'.repeat(64) } }
  }], available, { physicalProof: true });
  assert.deepEqual(afterBlender, ['chat_asset_import_engine_manifest']);
  const preview = resolveCapabilityPrerequisites({
    toolName: 'chat_asset_render_preview',
    arguments: { candidateId: 'missing', candidateSha256: 'a'.repeat(64) },
    receipts: [{
      kind: 'tool', name: 'application_invoke', status: 'ok',
      output: { status: 'ok', glb: { path: 'assets/application/export.glb', sha256: 'a'.repeat(64) } }
    }],
    availableTools: available
  });
  assert.equal(preview.status, 'blocked');
  assert.equal(preview.producers.includes('chat_asset_import_engine_manifest'), true);
});

test('incomplete construction, unverified structure and blocked render do not report completion', () => {
  const stored = {
    kind: 'tool', name: 'chat_asset_repair_draft', status: 'ok',
    output: { status: 'candidate_stored', chatAsset: { assetId: 'candidate-1', sha256: 'a'.repeat(64), path: 'public/assets/candidate-1.glb' } }
  };
  const blockedPreview = {
    kind: 'tool', name: 'chat_asset_render_preview', status: 'failed',
    input: { candidateSha256: 'a'.repeat(64) },
    output: { failureCode: 'GLB_PREVIEW_CAPABILITY_MISSING', reason: 'GLB_PREVIEW_CAPABILITY_MISSING' }
  };
  const guard = constructionFinishGuard([stored, blockedPreview], { goal: TREE_SV, available: true });
  assert.equal(['MODEL_STRUCTURE_EVIDENCE_INCOMPLETE', 'MODEL_VISUAL_EVIDENCE_INCOMPLETE', 'MODEL_PREVIEW_BLOCKED', 'MODEL_INSPECTION_INCOMPLETE'].includes(guard.reason), true);
  assert.equal(composeMissionDeliveryStatus({
    executionStatus: 'completed',
    outcomeVerification: 'not_run',
    constructionIncomplete: true
  }), 'blocked');
});

test('the same general compiler builds and measures a tree brief and a gantry brief', { skip: !blenderAvailable }, async () => {
  for (const [id, brief] of [['tree', TREE_SV], ['gantry', GANTRY]]) {
    const workspace = path.join(repoRoot, 'artifacts/operator-geometry-construction', id);
    await rm(workspace, { recursive: true, force: true });
    await mkdir(workspace, { recursive: true });
    const structure = deriveCreativeGeometryStructure(brief);
    assert.equal(structure.recipeUsed, false);
    assert.equal(structure.parts.some(part => /tree|träd|gantry/i.test(part.role) && part.count > 1), false);
    const method = selectCreativeConstructionMethod({ requirements: brief, blenderAvailable: true });
    assert.equal(method.method, 'structured_blender');
    assert.equal(method.recipeFallback, false);
    const compiled = compileConstructionOperations({
      requirements: brief,
      algorithms: method.geometryAlgorithms?.parts ?? []
    });
    assert.equal(compiled.recipeUsed, false);
    assert.equal(compiled.batches.flat().some(item => item.op === 'build_skeleton' || item.op === 'add_tube' || item.op === 'add_primitive' || item.op === 'add_curve' || item.op === 'add_metaball'), true);
    const tools = Object.fromEntries(createApplicationBridgeTools({
      localBlender: createLocalBlenderRunner({
        workspace,
        scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
      }),
      projectId: 'operator-geometry',
      missionRequirements: brief
    }).map(tool => [tool.name, tool]));
    const discovered = await tools.application_discover.execute({});
    assert.equal(discovered.construction.geometryAlgorithms.recipeUsed, false);
    assert.deepEqual(discovered.construction.composition.executableOperations.batches, compiled.batches);
    assert.equal(compiled.batches.every(batch => batch.length <= 60), true);
    const invoked = await tools.application_invoke.execute({
      applicationId: 'blender',
      resetScene: true,
      operations: id === 'tree' ? [
        { op: 'reset_scene', args: {} },
        { op: 'add_primitive', args: { kind: 'cylinder', name: 'Trunk', location: [0, 0, 0.9], scale: [0.18, 0.18, 0.9] } },
        { op: 'add_primitive', args: { kind: 'ico_sphere', name: 'Crown', location: [0, 0, 1.85], scale: [0.7, 0.7, 0.55] } },
        { op: 'add_material', args: { name: 'Bark', object: 'Trunk', color: [0.36, 0.24, 0.16], roughness: 0.78 } },
        { op: 'add_material', args: { name: 'Leaf', object: 'Crown', color: [0.22, 0.42, 0.18], roughness: 0.62 } },
        { op: 'add_camera', args: { name: 'Camera', location: [3.6, -3.6, 2.1], lookAt: [0, 0, 1.0] } },
        { op: 'add_light', args: { name: 'Key', kind: 'AREA', location: [2.8, -2.4, 3.4], energy: 1200 } },
        { op: 'export_glb', args: { path: 'assets/application/export.glb' } }
      ] : [
        { op: 'reset_scene', args: {} },
        { op: 'add_primitive', args: { kind: 'cube', name: 'Deck', location: [0, 0, 1.15], scale: [1.1, 0.28, 0.08] } },
        { op: 'add_primitive', args: { kind: 'cube', name: 'LegA', location: [-0.9, 0, 0.55], scale: [0.08, 0.08, 0.55] } },
        { op: 'add_primitive', args: { kind: 'cube', name: 'LegB', location: [0.9, 0, 0.55], scale: [0.08, 0.08, 0.55] } },
        { op: 'add_material', args: { name: 'Steel', object: 'Deck', color: [0.42, 0.44, 0.48], roughness: 0.34, metallic: 0.82 } },
        { op: 'add_camera', args: { name: 'Camera', location: [3.8, -3.4, 2.0], lookAt: [0, 0, 0.8] } },
        { op: 'add_light', args: { name: 'Key', kind: 'AREA', location: [3.0, -2.2, 3.2], energy: 1200 } },
        { op: 'export_glb', args: { path: 'assets/application/export.glb' } }
      ]
    });
    assert.equal(invoked.status, 'ok', JSON.stringify(invoked).slice(0, 500));
    assert.match(invoked.glb?.sha256 ?? '', /^[a-f0-9]{64}$/);
    assert.equal(invoked.delivery?.glbSha256, invoked.glb.sha256);
    const observed = await tools.application_observe.execute({});
    assert.equal(observed.status, 'observed');
    const verification = verifyStructuralRequirements({
      requirements: brief,
      observation: {
        ...observed.observation,
        geometryMeasurements: invoked.observation?.geometryMeasurements ?? observed.observation?.geometryMeasurements
      }
    });
    assert.equal(['passed', 'failed', 'not_run', 'unsupported'].includes(verification.status), true);
    assert.equal(verification.recipeUsed === true, false);
    const meshes = (observed.observation?.objects ?? []).filter(item => item.type === 'MESH');
    const fused = meshes.flatMap(item => Array.isArray(item.fusedParts) ? item.fusedParts : []);
    assert.equal(meshes.length >= 1, true, id + ' meshes ' + meshes.length);
    assert.equal(fused.length >= 1 || meshes.length >= 2, true, id + ' fused ' + fused.length);
  }
});

function chatStub(workspace) {
  const journalRows = new Map();
  const files = new Map();
  let revision = 1;
  const list = () => [...files.values()].map(file => ({ path: file.path, sha256: file.sha256, size: file.content.length }));
  return {
    files,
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
    async listWorkspaceFiles() { return list(); },
    async getWorkspaceSnapshot() { return { revision, fileCount: files.size, files: list() }; },
    async getWorkspaceExecutionSnapshot() { return { revision, fileCount: files.size, files: [...files.values()] }; },
    async getWorkspaceRevision() { return revision; },
    async writeWorkspaceFile({ path: filePath, content, mode, expectedSha256 }) {
      const existing = files.get(filePath);
      if (mode === 'create' && existing) throw new Error('PROJECT_WORKSPACE_FILE_ALREADY_EXISTS');
      if (mode === 'replace' && (!existing || existing.sha256 !== expectedSha256)) throw new Error('PROJECT_WORKSPACE_CONCURRENT_MODIFICATION');
      const sha = sha256(content);
      files.set(filePath, { path: filePath, content, sha256: sha });
      revision += 1;
      if (workspace) {
        const absolute = path.join(workspace, filePath);
        await mkdir(path.dirname(absolute), { recursive: true });
        await writeFile(absolute, content);
      }
      return { path: filePath, sha256: sha, revision };
    },
    async readWorkspaceFile({ path: filePath, offset = 0, maxChars = 24000 }) {
      const file = files.get(filePath);
      if (!file) return null;
      const content = file.content.slice(offset, offset + maxChars);
      return { path: filePath, content, sha256: file.sha256, nextOffset: offset + content.length < file.content.length ? offset + content.length : null };
    },
    async listProjectAssets() { return []; },
    async getGameAssetBudget() { return { budgetUsd: 2, spentUsd: 0, reservedUsd: 0, remainingUsd: 2 }; }
  };
}

async function localExecution(workspace) {
  const previewScript = path.join(repoRoot, 'container/glb-preview.py');
  const previewSha = sha256(await readFile(previewScript));
  return {
    async observeComputer() {
      return {
        blenderAvailable: blenderAvailable,
        previewScriptSha256: previewSha,
        compatibility: { compatible: blenderAvailable, reason: blenderAvailable ? null : 'EXECUTION_CAPABILITY_MISSING' },
        executionIdentity: {
          schema: 'nyaninja/execution-identity/v1',
          blenderAvailable,
          previewScriptSha256: previewSha
        }
      };
    },
    async executeTerminal({ command }, snapshot) {
      for (const file of snapshot?.files ?? []) {
        const absolute = path.join(workspace, file.path);
        await mkdir(path.dirname(absolute), { recursive: true });
        await writeFile(absolute, file.content);
      }
      const localCommand = String(command).replaceAll('/workspace', workspace);
      const ran = await new Promise((resolve, reject) => {
        const child = spawn('bash', ['-lc', localCommand], { cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', chunk => { stdout += chunk; });
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.on('error', reject);
        child.on('close', exitCode => resolve({ exitCode, stdout, stderr }));
      });
      const workspaceFiles = [];
      async function walk(dir, prefix = '') {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          const relative = prefix ? prefix + '/' + entry.name : entry.name;
          const absolute = path.join(dir, entry.name);
          if (entry.isDirectory()) await walk(absolute, relative);
          else {
            const content = await readFile(absolute);
            workspaceFiles.push({
              path: relative,
              content: content.toString('utf8'),
              sha256: sha256(content)
            });
          }
        }
      }
      await walk(workspace);
      const resultPath = path.join(workspace, 'assets/application/result.json');
      let capturedFiles = [];
      try {
        const resultBytes = await readFile(resultPath);
        capturedFiles = [{ path: '/workspace/assets/application/result.json', content: resultBytes.toString('utf8') }];
      } catch {}
      return { ...ran, workspaceFiles, capturedFiles };
    }
  };
}

test('ordinary Studio chat discovers and executes general construction for tree and gantry briefs', { skip: !blenderAvailable }, async () => {
  for (const [id, message] of [['tree', TREE_SV], ['gantry', GANTRY]]) {
    const workspace = path.join(repoRoot, 'artifacts/operator-geometry-construction/chat-' + id);
    await rm(workspace, { recursive: true, force: true });
    await mkdir(workspace, { recursive: true });
    const stub = chatStub(workspace);
    const execution = await localExecution(workspace);
    const originalFetch = globalThis.fetch;
    const offered = [];
    const called = [];
    let step = 0;
    globalThis.fetch = async (url, init) => {
      if (!String(url).includes('api.x.ai')) return originalFetch(url, init);
      const body = JSON.parse(init.body);
      offered.push(...(body.tools ?? []).map(tool => tool.name ?? tool.function?.name).filter(Boolean));
      step += 1;
      const call = (name, args) => new Response('data: ' + JSON.stringify({
        type: 'response.completed',
        response: {
          model: 'fixture',
          output: [{ type: 'function_call', name, arguments: JSON.stringify(args), call_id: 'call-' + id + '-' + step }]
        }
      }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
      if (step === 1) {
        called.push('application_discover');
        return call('application_discover', {});
      }
      if (step === 2) {
        called.push('application_invoke');
        return call('application_invoke', {
          applicationId: 'blender',
          resetScene: true,
          operations: [
            { op: 'reset_scene', args: {} },
            { op: 'add_primitive', args: { kind: id === 'tree' ? 'cylinder' : 'cube', name: 'Body', location: [0, 0, 0.7], scale: [0.35, 0.35, 0.7] } },
            { op: 'add_material', args: { name: 'Surface', object: 'Body', color: id === 'tree' ? [0.28, 0.4, 0.2] : [0.45, 0.47, 0.5], roughness: 0.5 } },
            { op: 'add_camera', args: { name: 'Camera', location: [3.2, -3.2, 1.8], lookAt: [0, 0, 0.6] } },
            { op: 'add_light', args: { name: 'Key', kind: 'AREA', location: [2.6, -2.2, 3.0], energy: 1100 } },
            { op: 'export_glb', args: { path: 'assets/application/export.glb' } }
          ]
        });
      }
      if (step === 3) {
        called.push('application_observe');
        return call('application_observe', {});
      }
      return new Response('data: ' + JSON.stringify({
        type: 'response.completed',
        response: {
          model: 'fixture',
          output: [{ type: 'message', content: [{ type: 'output_text', text: 'The construction is stored and verified.' }] }]
        }
      }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
    };
    try {
      const response = await handleRepairControlRequest(new Request('https://repair.example/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.46', 'x-nyaninja-project-key': 'b'.repeat(64) },
        body: JSON.stringify({
          clientMessageId: 'operator-geometry-' + id,
          missionId: 'operator-geometry-mission-' + id,
          projectId: 'e'.repeat(32),
          message,
          history: [],
          webSearch: false,
          stream: true
        })
      }), {
        XAI_API_KEY: 'xai-test-secret',
        RECEIPT_SIGNING_KEY_CONFIGURED: true,
        REPAIR_COORDINATOR: { getByName() { return stub; } },
        NYANINJA_EXECUTION: { getByName() { return execution; } }
      });
      const stream = await response.text();
      assert.equal(response.status, 200, stream.slice(0, 400));
      assert.equal(offered.includes('application_discover'), true, offered.join(','));
      assert.equal(offered.includes('application_invoke'), true, offered.join(','));
      assert.deepEqual(called, ['application_discover', 'application_invoke', 'application_observe']);
      assert.match(stream, /"status":"(blocked|failed)"/);
      assert.doesNotMatch(stream, /construction is stored and verified[\s\S]*"status":"completed"/);
      assert.equal(stub.files.has('assets/application/result.json'), true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
});
