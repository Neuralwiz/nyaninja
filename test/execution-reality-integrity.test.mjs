import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { composeExecutionIdentity, inspectContainerReplacement, inspectExecutionCompatibility, PREVIEW_IMPLEMENTATION_ID } from '../src/core/execution-identity.mjs';
import { composeDeclaredOutputCapture, verifyDeclaredOutputCapture } from '../src/core/declared-output-capture.mjs';
import { previewFailureStillApplies } from '../src/core/preview-failure-scope.mjs';
import { inspectRenderReuse, composeRenderReuseIdentity } from '../src/core/render-reuse.mjs';
import { constructionFinishGuard } from '../src/core/construction-finish-guard.mjs';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
const allow = async () => ({ allowed: true });

test('worker deployment does not prove a running container has the new revision', () => {
  const identity = composeExecutionIdentity({
    workerRevision: 'a'.repeat(40),
    containerStartedWorkerRevision: 'b'.repeat(40),
    containerInstanceId: 'c'.repeat(64),
    previewScriptSha256: 'd'.repeat(64),
    blenderAvailable: true,
    toolchainIdentity: 'e'.repeat(64)
  });
  assert.equal(identity.workerContainerMismatch, true);
  const compatibility = inspectExecutionCompatibility(identity, { requiredExecutables: ['blender', 'glb-preview.py'] });
  assert.equal(compatibility.compatible, true);
  assert.equal(compatibility.reason, 'COMPATIBLE_OLDER_CONTAINER');
});

test('missing blender is a capability gap rather than a compatible older environment', () => {
  const identity = composeExecutionIdentity({
    workerRevision: 'a'.repeat(40),
    containerStartedWorkerRevision: 'a'.repeat(40),
    previewScriptSha256: 'd'.repeat(64),
    blenderAvailable: false
  });
  const compatibility = inspectExecutionCompatibility(identity, { requiredExecutables: ['blender'] });
  assert.equal(compatibility.compatible, false);
  assert.equal(compatibility.reason, 'EXECUTION_CAPABILITY_MISSING');
  assert.deepEqual(compatibility.missing, ['blender']);
});

test('container replacement inspection never auto-destroys a running computer', () => {
  const inspection = inspectContainerReplacement({
    running: true,
    activeRunnerJobs: 1,
    snapshotPresent: true,
    projectDataDurable: true
  });
  assert.equal(inspection.autoDestroy, false);
  assert.equal(inspection.replacementSafe, false);
  assert.equal(inspection.reason, 'CONTAINER_ACTIVE_EXECUTION');
});

test('declared output capture fails closed on missing, invalid or incomplete files', () => {
  const png = Buffer.from('png-bytes');
  const file = {
    path: '/workspace/assets/preview/x/preview.png',
    size: png.length,
    sha256: sha(png),
    contentBase64: png.toString('base64')
  };
  const complete = composeDeclaredOutputCapture({
    paths: [file.path],
    files: [file],
    executionIdentity: { digest: 'a'.repeat(64) }
  });
  assert.equal(verifyDeclaredOutputCapture(complete, { requiredPaths: [file.path] }).ok, true);
  const missing = composeDeclaredOutputCapture({
    paths: [file.path],
    files: [],
    captureError: 'CONTAINER_FILE_NOT_FOUND'
  });
  assert.equal(verifyDeclaredOutputCapture(missing, { requiredPaths: [file.path] }).reason, 'DECLARED_OUTPUT_MISSING');
  const invalid = composeDeclaredOutputCapture({ paths: [file.path], files: [{ ...file, sha256: 'b'.repeat(64) }] });
  assert.equal(invalid.complete, false);
  const interrupted = composeDeclaredOutputCapture({
    paths: [file.path],
    files: [{ ...file, size: png.length + 4 }]
  });
  assert.equal(interrupted.files[0].complete, false);
});

test('unchanged deterministic preview failure stays blocked and a changed implementation reopens one attempt', () => {
  const candidateSha256 = 'a'.repeat(64);
  const unchanged = [{
    kind: 'tool',
    name: 'chat_asset_render_preview',
    status: 'failed',
    input: { candidateSha256 },
    output: { failureCode: 'GLB_PREVIEW_FILE_MISSING', implementationId: PREVIEW_IMPLEMENTATION_ID, environmentDigest: 'b'.repeat(64) }
  }];
  assert.equal(previewFailureStillApplies(unchanged, {
    candidateSha256,
    implementationId: PREVIEW_IMPLEMENTATION_ID,
    environmentDigest: 'b'.repeat(64)
  }), true);
  const legacy = [{
    kind: 'tool',
    name: 'chat_asset_render_preview',
    status: 'failed',
    input: { candidateSha256 },
    output: { failureCode: 'GLB_PREVIEW_FILE_MISSING' }
  }];
  assert.equal(previewFailureStillApplies(legacy, {
    candidateSha256,
    implementationId: PREVIEW_IMPLEMENTATION_ID
  }), false);
  const auth = [{
    kind: 'tool',
    name: 'chat_asset_render_preview',
    status: 'failed',
    input: { candidateSha256 },
    output: { failureCode: 'APPROVAL_REQUIRED', implementationId: 'older' }
  }];
  assert.equal(previewFailureStillApplies(auth, { candidateSha256, implementationId: PREVIEW_IMPLEMENTATION_ID }), true);
});

test('finish guard returns a blocked preview outcome instead of another model round', async () => {
  const candidateSha256 = 'a'.repeat(64);
  const rows = [
    { kind: 'tool', name: 'chat_asset_compile_graph', status: 'ok', output: { status: 'candidate_stored', chatAsset: { assetId: 'candidate-1', sha256: candidateSha256 } } },
    { kind: 'tool', name: 'chat_asset_inspect', status: 'ok', output: { assetId: 'candidate-1', sha256: candidateSha256 } },
    { kind: 'tool', name: 'chat_asset_render_preview', status: 'failed', input: { candidateSha256 }, output: { failureCode: 'GLB_PREVIEW_FILE_MISSING', implementationId: PREVIEW_IMPLEMENTATION_ID } }
  ];
  const guard = constructionFinishGuard(rows, {
    goal: 'Skapa en 3D-modell med rendered preview',
    available: true,
    implementationId: PREVIEW_IMPLEMENTATION_ID
  });
  assert.equal(guard.reason, 'MODEL_PREVIEW_BLOCKED');
  assert.equal(guard.blocked, true);
  let turns = 0;
  const result = await runAgent({
    runId: 'preview-blocked',
    goal: 'Skapa en 3D-modell med rendered preview',
    model: { complete: async () => { turns += 1; return { kind: 'final', text: 'Preview is blocked.' }; } },
    registry: new ToolRegistry(),
    authorizeTool: allow,
    answerPolicy,
    finishGuard: () => guard,
    priorMissionReceipts: rows,
    policy: runPolicy({ maxSteps: 4 })
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'MODEL_PREVIEW_BLOCKED');
  assert.equal(turns, 1);
});

test('camera change invalidates render reuse without changing geometry identity', () => {
  const expected = {
    inputSha256: 'a'.repeat(64),
    view: 'three-quarter',
    cameraDigest: 'b'.repeat(64),
    environmentDigest: 'c'.repeat(64),
    implementationId: PREVIEW_IMPLEMENTATION_ID
  };
  const record = {
    ...expected,
    artifactSha256: 'd'.repeat(64),
    artifactSize: 128
  };
  assert.equal(inspectRenderReuse(record, expected, { sha256: record.artifactSha256, size: 128 }).reuse, true);
  assert.equal(inspectRenderReuse(record, { ...expected, view: 'front' }).reason, 'RENDER_REUSE_CAMERA_CHANGED');
  assert.equal(composeRenderReuseIdentity(expected).inputSha256, expected.inputSha256);
  assert.equal(inspectRenderReuse({ ...record, artifactSha256: 'e'.repeat(64) }, expected, { sha256: record.artifactSha256, size: 128 }).reason, 'RENDER_REUSE_ARTIFACT_MISMATCH');
});
