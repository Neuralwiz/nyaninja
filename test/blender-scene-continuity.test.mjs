import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';

function toolsFor(localBlender, projectCoordinator = null) {
  return Object.fromEntries(createApplicationBridgeTools({
    localBlender, projectCoordinator, projectId: 'scene-continuity'
  }).map(tool => [tool.name, tool]));
}

test('observe does not create an empty scene when persisted Blender scene is missing', async () => {
  let runs = 0;
  const tools = toolsFor({
    blendExists: async () => false,
    run: async () => { runs++; throw new Error('BLENDER_SHOULD_NOT_RUN'); }
  });
  const result = await tools.application_observe.execute({});
  assert.equal(result.status, 'not_initialized');
  assert.equal(result.reason, 'BLENDER_SCENE_NOT_PERSISTED');
  assert.equal(runs, 0);
});

test('observe resumes persisted Blender scene rather than resetting it', async () => {
  let request;
  const tools = toolsFor({
    blendExists: async () => true,
    run: async value => {
      request = value;
      return { status: 'failed', reason: 'INTENTIONAL_STOP_BEFORE_BLENDER' };
    }
  });
  const result = await tools.application_observe.execute({});
  assert.equal(result.reason, 'INTENTIONAL_STOP_BEFORE_BLENDER');
  assert.equal(request.resumeBlend, 'assets/application/scene.blend');
  assert.equal(request.resetScene, undefined);
  assert.deepEqual(request.operations, [
    { op: 'measure_geometry', args: {} },
    { op: 'sample_motion', args: {} },
    { op: 'inspect', args: {} }
  ]);
});

test('explicit reset and resume cannot silently select different Blender state', async () => {
  let runs = 0;
  const tools = toolsFor({
    blendExists: async () => true,
    run: async () => { runs++; throw new Error('BLENDER_SHOULD_NOT_RUN'); }
  });
  await assert.rejects(() => tools.application_invoke.execute({
    applicationId: 'blender',
    resetScene: true,
    resumeBlend: 'assets/application/scene.blend',
    operations: [{ op: 'inspect', args: {} }]
  }), /BLENDER_SCENE_STATE_CONFLICT/);
  assert.equal(runs, 0);
});

test('mutation forwards optimistic scene identity to Blender before any changes', async () => {
  let request;
  const tools = toolsFor({
    blendExists: async () => true,
    run: async value => {
      request = value;
      return { status: 'failed', reason: 'INTENTIONAL_STOP_BEFORE_BLENDER' };
    }
  });
  const expected = 'a'.repeat(64);
  const result = await tools.application_invoke.execute({
    applicationId: 'blender',
    expectedSceneDigest: expected,
    operations: [{ op: 'inspect', args: {} }]
  });
  assert.equal(result.reason, 'INTENTIONAL_STOP_BEFORE_BLENDER');
  assert.equal(request.expectedSceneDigest, expected);
  assert.equal(request.resumeBlend, 'assets/application/scene.blend');
});

test('rejects stale scene preconditions combined with destructive reset', async () => {
  let runs = 0;
  const tools = toolsFor({
    blendExists: async () => true,
    run: async () => { runs++; throw new Error('BLENDER_SHOULD_NOT_RUN'); }
  });
  await assert.rejects(() => tools.application_invoke.execute({
    applicationId: 'blender',
    expectedSceneDigest: 'a'.repeat(64),
    resetScene: true,
    operations: [{ op: 'inspect', args: {} }]
  }), /BLENDER_EXPECTED_SCENE_INVALID/);
  assert.equal(runs, 0);
});

test('application discovery exposes valid Blender operation names and basic argument hints', async () => {
  const tools = toolsFor({
    observe: async () => ({ toolchain: [{ name: 'blender', available: true, version: '4.0' }] })
  });
  const result = await tools.application_discover.execute({});
  assert.equal(result.status, 'observed');
  assert.ok(result.blenderOperationCatalog.operationNames.includes('add_primitive'));
  assert.ok(result.blenderOperationCatalog.operationNames.includes('render_views'));
  assert.deepEqual(result.blenderOperationCatalog.argumentHints.add_primitive.required, ['kind', 'name']);
});

test('repeated Blender observations reuse unchanged bridge files and bind a fresh request identity', async () => {
  const files = new Map([
    ['assets/application/scene.blend', { path: '/workspace/assets/application/scene.blend', sha256: 'a'.repeat(64) }]
  ]);
  let writes = 0;
  let executions = 0;
  const coordinator = {
    listWorkspaceFiles: async () => [...files.values()],
    writeWorkspaceFile: async ({ path, content }) => {
      writes++;
      files.set(path, { path: '/workspace/' + path, content,
        sha256: createHash('sha256').update(content).digest('hex') });
    },
    getWorkspaceExecutionSnapshot: async () => ({ files: [...files.values()] })
  };
  const executionAgent = {
    executeTerminal: async () => {
      executions++;
      return { exitCode: 1, stderr: 'INTENTIONAL_STOP' };
    }
  };
  const tools = Object.fromEntries(createApplicationBridgeTools({
    executionAgent, projectCoordinator: coordinator, projectId: 'blender-cost'
  }).map(tool => [tool.name, tool]));
  const first = await tools.application_observe.execute({});
  assert.equal(first.status, 'failed');
  assert.equal(writes, 3, 'first observation persists request, Blender bridge and geometry library');
  const firstRequest = JSON.parse(files.get('assets/application/request.json').content);
  const bridgeSha = files.get('assets/application/blender-bridge.py').sha256;
  const geomSha = files.get('assets/application/blender_geom_lib.py').sha256;
  const second = await tools.application_observe.execute({});
  assert.equal(second.status, 'failed');
  assert.equal(writes, 4, 'a repeated observation rewrites only the uniquely identified request');
  const secondRequest = JSON.parse(files.get('assets/application/request.json').content);
  assert.equal(typeof firstRequest.requestId, 'string');
  assert.equal(typeof secondRequest.requestId, 'string');
  assert.notEqual(secondRequest.requestId, firstRequest.requestId);
  assert.equal(files.get('assets/application/blender-bridge.py').sha256, bridgeSha);
  assert.equal(files.get('assets/application/blender_geom_lib.py').sha256, geomSha);
  assert.equal(executions, 2, 'observations still execute; only redundant storage writes are skipped');
});
