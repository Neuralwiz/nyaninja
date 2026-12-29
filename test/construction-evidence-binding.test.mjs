import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { constructionCompletionLevels, constructionFinishGuard, constructionStructuralEvidence } from '../src/core/construction-finish-guard.mjs';
import { creativeStructureDigest } from '../src/core/creative-geometry-structure.mjs';

const sha = 'a'.repeat(64);
const goal = 'Create a 3D model with four legs and three hanging lanterns.';
const candidate = { kind: 'tool', name: 'chat_asset_import_engine_manifest', status: 'ok',
  output: { status: 'candidate_stored', chatAsset: { assetId: 'candidate', sha256: sha } } };
const evidence = (status, brief = goal, hash = sha) => ({ kind: 'tool', name: 'application_observe', status: 'ok',
  output: { requirementSatisfaction: { status, structureDigest: creativeStructureDigest(brief), glbSha256: hash } } });
const invoke = localBlender => createApplicationBridgeTools({ localBlender, missionRequirements: goal })
  .find(tool => tool.name === 'application_invoke').execute;
const imported = { op: 'import_mesh', args: { path: 'assets/application/export.glb' } };
const isolated = { applicationId: 'blender', isolateVerification: true, expectedCandidateSha256: sha, operations: [imported] };

test('Operator scheduling, completion and guard use the same brief and candidate evidence', () => {
  const unchecked = [candidate, evidence('not_run')];
  assert.equal(constructionStructuralEvidence(unchecked, goal).status, 'not_run');
  assert.equal(constructionCompletionLevels(unchecked, { goal }).structuralRequirements, 'not_run');
  assert.equal(constructionFinishGuard(unchecked, { goal }).reason, 'MODEL_STRUCTURE_EVIDENCE_INCOMPLETE');
  for (const bad of [evidence('passed', 'Build a 3D model with two wheels'), evidence('passed', goal, 'b'.repeat(64))]) {
    const rows = [candidate, bad];
    assert.equal(constructionStructuralEvidence(rows, goal), null);
    assert.equal(constructionCompletionLevels(rows, { goal }).structuralRequirements, 'not_run');
    assert.equal(constructionFinishGuard(rows, { goal }).reason, 'MODEL_STRUCTURE_EVIDENCE_INCOMPLETE');
  }
  const rows = [candidate, evidence('failed'), evidence('passed', 'Build a 3D model with two wheels')];
  assert.equal(constructionStructuralEvidence(rows, goal).status, 'failed');
  assert.equal(constructionFinishGuard(rows, { goal }).reason, 'MODEL_REQUIREMENT_UNSATISFIED');
  assert.equal(constructionFinishGuard([...rows, evidence('passed')], { goal }), null);
});

test('isolation refuses mutation and missing actual candidate identity before Blender executes', async () => {
  let runs = 0;
  const execute = invoke({ run: async () => { runs++; throw Error('unexpected Blender execution'); } });
  await assert.rejects(execute({ ...isolated, expectedCandidateSha256: undefined }), /BLENDER_VERIFICATION_CANDIDATE_REQUIRED/);
  await assert.rejects(execute({ ...isolated, operations: [{ op: 'inspect', args: {} }] }), /BLENDER_VERIFICATION_OPERATION_FORBIDDEN/);
  await assert.rejects(execute({ ...isolated, operations: [imported, { op: 'add_primitive', args: { kind: 'cube', name: 'Fake' } }] }), /BLENDER_VERIFICATION_OPERATION_FORBIDDEN/);
  await assert.rejects(execute({ ...isolated, operations: [imported, imported] }), /BLENDER_VERIFICATION_OPERATION_FORBIDDEN/);
  assert.equal(runs, 0);
});

test('verification must have one successful import receipt for the exact path and hash', async () => {
  const cases = [
    [[], 'CANDIDATE_IDENTITY_UNBOUND'],
    [[{ op: 'import_mesh', status: 'ok', output: { path: imported.args.path } }], 'CANDIDATE_IDENTITY_UNBOUND'],
    [[{ op: 'import_mesh', status: 'ok', output: { path: 'other.glb', sha256: sha } }], 'CANDIDATE_IDENTITY_UNBOUND'],
    [[{ op: 'import_mesh', status: 'ok', output: { path: imported.args.path, sha256: 'b'.repeat(64) } }], 'CANDIDATE_IDENTITY_MISMATCH']
  ];
  for (const [receipts, reason] of cases) {
    const execute = invoke({ readBytes: async () => null, run: async () => ({ status: 'ok', result: { observation: {}, receipts } }) });
    const output = await execute(isolated);
    assert.equal(output.status, 'failed');
    assert.equal(output.reason, reason);
  }
});

test('real Blender: stale export is unbound and isolated byte verification preserves saved construction', async t => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-evidence-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const localBlender = createLocalBlenderRunner({ workspace, scriptPath: fileURLToPath(new URL('../src/core/blender-bridge.py', import.meta.url)) });
  let available = false;
  try { available = (await localBlender.observe()).blenderAvailable; } catch { /* optional local Blender */ }
  if (!available) return t.skip('Blender not installed');
  const tools = Object.fromEntries(createApplicationBridgeTools({ localBlender, projectId: 'evidence', missionRequirements: goal }).map(tool => [tool.name, tool.execute]));
  const built = await tools.application_invoke({ applicationId: 'blender', resetScene: true, operations: [
    { op: 'add_primitive', args: { kind: 'cube', name: 'Marker', location: [0, 0, 0.5] } },
    { op: 'export_glb', args: { path: imported.args.path } }
  ] });
  assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 500));
  const file = path.join(workspace, imported.args.path);
  const bytes = await readFile(file);
  const hash = createHash('sha256').update(bytes).digest('hex');
  assert.equal(built.glbSha256, hash);
  assert.equal((await tools.application_observe({})).glbSha256, hash);
  await writeFile(file, Buffer.concat([bytes, Buffer.from([0])]));
  assert.equal((await tools.application_observe({})).glbSha256, null);
  await writeFile(file, bytes);
  const moved = await tools.application_invoke({ applicationId: 'blender', operations: [
    { op: 'measure_geometry', args: {} },
    { op: 'transform', args: { name: 'Marker', location: [1, 0, 0.5] } }
  ] });
  assert.equal(moved.status, 'ok');
  assert.equal(moved.glbSha256, null);
  assert.equal((await tools.application_observe({})).glbSha256, null);
  const before = await localBlender.readBytes('assets/application/scene.blend');
  const verified = await tools.application_invoke({ ...isolated, expectedCandidateSha256: hash });
  assert.equal(verified.status, 'ok', JSON.stringify(verified).slice(0, 500));
  assert.equal(verified.importedSha256, hash);
  assert.equal(verified.requirementSatisfaction.glbSha256, hash);
  assert.equal(verified.requirementSatisfaction.status, 'failed');
  assert.deepEqual(await localBlender.readBytes('assets/application/scene.blend'), before);
});
