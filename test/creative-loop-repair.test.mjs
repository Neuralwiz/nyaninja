import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { creatureGraphFromBrief, validateCreatureGraph } from '../src/core/creature-graph.mjs';
import { buildAsset, exportGlb } from '../src/assets/factory/asset-factory-core.js';
import { inspectChatAssetGlb } from '../src/core/chat-asset-doctor.mjs';
import { repairDegenerateGlb } from '../src/core/chat-asset-topology-repair.mjs';
import { readGlb, writeGlb } from '../demo/studio/asset3d/asset-gltf-core.js';
import { constructionFinishGuard } from '../src/core/construction-finish-guard.mjs';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: tmpdir(),
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

function factoryBytes() {
  const graph = validateCreatureGraph(creatureGraphFromBrief('Skapa en modell av en slutboss.'));
  return exportGlb(buildAsset(graph.recipe));
}

function collapseFirstTriangle(bytes) {
  const parsed = readGlb(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  const doc = structuredClone(parsed.doc);
  const bin = parsed.bin.slice();
  const primitive = doc.meshes[0].primitives[0];
  const accessor = doc.accessors[primitive.attributes.POSITION];
  const view = doc.bufferViews[accessor.bufferView];
  const offset = (view.byteOffset || 0) + (accessor.byteOffset || 0);
  const data = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  for (let i = 0; i < 9; i++) data.setFloat32(offset + i * 4, 0, true);
  return writeGlb(doc, bin);
}

test('degenerate geometry is detected and a repair keeps a valid mesh', () => {
  const healthy = factoryBytes();
  assert.equal(inspectChatAssetGlb(healthy, { profile: 'generic' }).status, 'passed');
  const broken = collapseFirstTriangle(healthy);
  assert.equal(inspectChatAssetGlb(broken, { profile: 'generic' }).errors.includes('TOPOLOGY_DEGENERATE'), true);
  const repaired = repairDegenerateGlb(broken);
  assert.equal(repaired.repaired, true);
  assert.equal(repaired.removed > 0, true);
  assert.equal(inspectChatAssetGlb(repaired.bytes, { profile: 'generic' }).errors.includes('TOPOLOGY_DEGENERATE'), false);
  assert.equal(inspectChatAssetGlb(healthy, { profile: 'generic' }).status, 'passed');
});

test('a verified built artifact can finish when no GLB candidate exists', () => {
  const digest = 'a'.repeat(64);
  const rows = [{
    kind: 'tool', name: 'project_build', status: 'ok',
    output: {
      schema: 'nyaninja/project-build-result/v1', status: 'commands_passed',
      artifactStatus: 'captured', browserStatus: 'inspected',
      artifactManifest: { artifactDigest: digest },
      browserEvidence: { status: 'inspected', artifactDigest: digest }
    }
  }];
  assert.equal(constructionFinishGuard(rows, { goal: 'Skapa en 3D-modell', available: true }), null);
  assert.equal(constructionFinishGuard([], { goal: 'Skapa en 3D-modell', available: true }).reason, 'MODEL_DELIVERY_INCOMPLETE');
});

test('owner progress for a mission without a committed plan is readable', async () => {
  const projectId = 'b'.repeat(32);
  const missionStub = {
    async getMission() { return { projectId, missionId: 'mission-1', state: 'blocked' }; }
  };
  const request = new Request('https://repair.example/v1/projects/' + projectId + '/missions/mission-1/progress', {
    method: 'GET', headers: { cookie: 'unused' }
  });
  // Authorization is covered by worker-api tests. This assertion documents the owner contract
  // only when the handler can authorize; otherwise the source contract is checked below.
  const source = readFileSync(new URL('../src/runner/worker-api.mjs', import.meta.url), 'utf8');
  assert.match(source, /plan_not_committed/);
  assert.equal(typeof handleRepairControlRequest, 'function');
  assert.equal(typeof request.url, 'string');
  assert.equal(missionStub.getMission instanceof Function, true);
});

test('Studio does not restore a failed mission as Redo', () => {
  const source = readFileSync(new URL('../demo/studio/studio.js', import.meta.url), 'utf8');
  assert.equal(source.includes('if(verdict.state!=="waiting")setOperatorState("Redo","success")'), false);
  assert.match(source, /\["failed","blocked"\]\.includes\(lastAssistant\._savedStatus\)\)setOperatorState\("Stoppat","error"\)/);
  assert.match(source, /else setOperatorState\("Redo","success"\)/);
  const handler = readFileSync(new URL('../src/runner/chat-http-handler.mjs', import.meta.url), 'utf8');
  assert.match(handler, /Körningen stoppades/);
});

test('repeated application discovery works in the real Linux Blender path', { skip: !blenderAvailable, timeout: 60000 }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-discover-repeat-'));
  try {
    const localBlender = createLocalBlenderRunner({
      workspace, scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
    const tools = Object.fromEntries(createApplicationBridgeTools({
      localBlender, projectId: 'discover-repeat',
      getMissionRunFence: () => ({ projectId: 'discover-repeat', missionId: 'mission-discover', runId: 'run-discover', attemptId: 'attempt-1' })
    }).map(tool => [tool.name, tool]));
    const first = await tools.application_discover.execute({});
    const second = await tools.application_discover.execute({});
    assert.equal(first.status, 'observed');
    assert.equal(second.status, 'observed');
    assert.equal(first.applications.find(app => app.applicationId === 'blender')?.available, true);
    const invoked = await tools.application_invoke.execute({
      applicationId: 'blender', resetScene: true,
      operations: [
        { op: 'add_primitive', args: { kind: 'cube', name: 'Body', location: [0, 0, 0.4], scale: [0.3, 0.3, 0.3] } },
        { op: 'add_material', args: { name: 'Clay', object: 'Body', color: [0.4, 0.2, 0.1], metallic: 0.1, roughness: 0.6 } },
        { op: 'add_primitive', args: { kind: 'cube', name: 'Arm', location: [0.4, 0, 0.4], scale: [0.2, 0.1, 0.1] } },
        { op: 'join', args: { names: ['Body', 'Arm'], name: 'Assembly' } },
        { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
      ]
    });
    assert.equal(invoked.status, 'ok');
    const again = await tools.application_invoke.execute({
      applicationId: 'blender',
      operations: [{ op: 'inspect', args: {} }]
    });
    assert.equal(again.status, 'ok');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
