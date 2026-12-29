import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: tmpdir(),
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

async function withRunner(fn) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-txn-script-'));
  try {
    const runner = createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
    return await fn(runner, workspace);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

const receipt = (ran, op) => ran.result?.receipts?.find(item => item.op === op)?.output ?? null;
const objectNamed = (ran, name) => ran.result?.observation?.objects?.find(item => item.name === name) ?? null;

const seedScene = [
  { op: 'add_primitive', args: { kind: 'cube', name: 'Core', location: [0, 0, 0.3], scale: [0.4, 0.4, 0.3] } },
  { op: 'add_primitive', args: { kind: 'cube', name: 'Keeper', location: [0, 1.2, 0.2], scale: [0.15, 0.15, 0.15] } },
  { op: 'save_blend', args: { path: 'assets/application/scene.blend' } },
  { op: 'inspect', args: {} }
];

test('isolated script records a candidate and keeps unrelated objects unchanged', { skip: !blenderAvailable }, async () => {
  await withRunner(async (runner) => {
    const seeded = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: seedScene
    });
    assert.equal(seeded.status, 'ok', JSON.stringify(seeded).slice(0, 400));
    const keeper = objectNamed(seeded, 'Keeper');
    const ran = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      expectedSceneDigest: seeded.result.observation.sceneDigest,
      operations: [
        { op: 'run_isolated_script', args: {
          path: 'assets/application/scripts/add-arm.py',
          preserveObjects: ['Keeper', 'Core'],
          source: 'bpy.ops.mesh.primitive_cube_add(location=(0.7, 0, 0.3))\nbpy.context.object.name = "Arm"\nbpy.context.object.scale = (0.18, 0.12, 0.12)\nresult = {"added": "Arm"}\n'
        } },
        { op: 'save_blend', args: { path: 'assets/application/scene.blend' } },
        { op: 'inspect', args: {} }
      ]
    });
    assert.equal(ran.status, 'ok', JSON.stringify(ran).slice(0, 600));
    const script = receipt(ran, 'run_isolated_script');
    assert.equal(script.committed, true);
    assert.equal(script.reexecuted, false);
    assert.match(script.candidateSha256, /^[a-f0-9]{64}$/);
    assert.equal(existsSync(path.join(runner.workspace, 'assets/application/candidates', script.candidateId)), false);
    assert.equal(script.baselineSceneDigest, seeded.result.observation.sceneDigest);
    assert.equal(script.effects.objects.added.includes('Arm'), true);
    assert.deepEqual(script.preservation.unchangedObjects.sort(), ['Core', 'Keeper']);
    const afterKeeper = objectNamed(ran, 'Keeper');
    assert.equal(afterKeeper.meshIdentity, keeper.meshIdentity);
    assert.deepEqual(afterKeeper.worldBounds, keeper.worldBounds);
    assert.equal(objectNamed(ran, 'Arm') != null, true);
  });
});

test('a foreign temp blend created during a read-only script is not treated as a side effect', { skip: !blenderAvailable }, async () => {
  await withRunner(async (runner) => {
    const foreign = path.join(tmpdir(), 'nyaninja-foreign-' + Date.now() + '.blend');
    const seeded = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: seedScene
    });
    assert.equal(seeded.status, 'ok');
    const pending = runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      expectedSceneDigest: seeded.result.observation.sceneDigest,
      operations: [
        { op: 'run_isolated_script', args: {
          path: 'assets/application/scripts/measure-only.py',
          source: 'total = 0\nfor i in range(4000000):\n    total = total + i\nobj = bpy.data.objects["Core"]\nresult = {"vertices": len(obj.data.vertices), "total": total}\n'
        } }
      ]
    });
    await new Promise(resolve => setTimeout(resolve, 1200));
    await writeFile(foreign, 'foreign-blend');
    const ran = await pending;
    try {
      assert.equal(ran.status, 'ok', JSON.stringify({
        status: ran.status,
        reason: ran.reason,
        stderr: ran.terminal?.stderr,
        stdout: String(ran.terminal?.stdout || '').slice(-1500)
      }));
      assert.equal(existsSync(foreign), true);
    } finally {
      await unlink(foreign).catch(() => {});
    }
  });
});

async function runIsolated(runner, source, name) {
  const seeded = await runner.run({
    schema: 'nyaninja/blender-bridge-request/v1',
    resetScene: true,
    operations: seedScene
  });
  assert.equal(seeded.status, 'ok');
  const ran = await runner.run({
    schema: 'nyaninja/blender-bridge-request/v1',
    resumeBlend: 'assets/application/scene.blend',
    expectedSceneDigest: seeded.result.observation.sceneDigest,
    operations: [
      { op: 'run_isolated_script', args: { path: 'assets/application/scripts/' + name + '.py', source } },
      { op: 'inspect', args: {} }
    ]
  });
  return { seeded, ran };
}

test('isolated script cannot copy-write a new blend into /tmp', { skip: !blenderAvailable }, async () => {
  await withRunner(async (runner) => {
    const target = path.join(tmpdir(), 'nyaninja-script-copy-' + Date.now() + '.blend');
    const { seeded, ran } = await runIsolated(
      runner,
      'bpy.ops.wm.save_as_mainfile(filepath=' + JSON.stringify(target) + ', copy=True)\nresult = {"saved": True}\n',
      'copy-tmp'
    );
    try {
      assert.notEqual(ran.status, 'ok', ran.diagnostic || JSON.stringify(ran).slice(0, 500));
      assert.match(JSON.stringify(ran), /BLENDER_SCRIPT_SIDE_EFFECT/);
      assert.equal(existsSync(target), false);
      const inspected = await runner.run({
        schema: 'nyaninja/blender-bridge-request/v1',
        resumeBlend: 'assets/application/scene.blend',
        operations: [{ op: 'inspect', args: {} }]
      });
      assert.equal(inspected.result.observation.sceneDigest, seeded.result.observation.sceneDigest);
    } finally {
      await unlink(target).catch(() => {});
    }
  });
});

test('isolated script cannot save over the current blend', { skip: !blenderAvailable }, async () => {
  await withRunner(async (runner, workspace) => {
    const current = path.join(workspace, 'assets/application/scene.blend');
    const { seeded, ran } = await runIsolated(
      runner,
      'bpy.ops.mesh.primitive_cube_add(location=(3, 0, 0))\nbpy.context.object.name = "Intruder"\nbpy.ops.wm.save_as_mainfile(filepath=' + JSON.stringify(current) + ')\nresult = {"saved": True}\n',
      'overwrite-current'
    );
    assert.notEqual(ran.status, 'ok', ran.diagnostic || JSON.stringify(ran).slice(0, 500));
    assert.match(JSON.stringify(ran), /BLENDER_SCRIPT_SIDE_EFFECT/);
    const inspected = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [{ op: 'inspect', args: {} }]
    });
    assert.equal(inspected.result.observation.sceneDigest, seeded.result.observation.sceneDigest);
    assert.equal(objectNamed(inspected, 'Intruder'), null);
  });
});

test('isolated script cannot save over the blend it is running', { skip: !blenderAvailable }, async () => {
  await withRunner(async (runner) => {
    const { seeded, ran } = await runIsolated(
      runner,
      'bpy.ops.mesh.primitive_cube_add(location=(3, 0, 0))\nbpy.context.object.name = "Intruder"\nbpy.ops.wm.save_mainfile()\nresult = {"saved": True}\n',
      'save-current'
    );
    assert.notEqual(ran.status, 'ok', ran.diagnostic || JSON.stringify(ran).slice(0, 500));
    assert.match(JSON.stringify(ran), /BLENDER_SCRIPT_SIDE_EFFECT/);
    const inspected = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [{ op: 'inspect', args: {} }]
    });
    assert.equal(inspected.result.observation.sceneDigest, seeded.result.observation.sceneDigest);
    assert.equal(objectNamed(inspected, 'Intruder'), null);
  });
});

test('isolated script cannot raw-write an image outside the save proxy', { skip: !blenderAvailable }, async () => {
  await withRunner(async (runner) => {
    const target = path.join('/var/tmp', 'nyaninja-script-raw-' + Date.now() + '.png');
    const { seeded, ran } = await runIsolated(
      runner,
      'img = bpy.data.images.new("RawWrite", 4, 4)\nimg.filepath_raw = ' + JSON.stringify(target) + '\nimg.file_format = "PNG"\nimg.save()\nresult = {"saved": True}\n',
      'raw-image'
    );
    try {
      assert.notEqual(ran.status, 'ok', ran.diagnostic || JSON.stringify(ran).slice(0, 500));
      assert.match(JSON.stringify(ran), /BLENDER_SCRIPT_SIDE_EFFECT/);
      assert.equal(existsSync(target), false);
      const inspected = await runner.run({
        schema: 'nyaninja/blender-bridge-request/v1',
        resumeBlend: 'assets/application/scene.blend',
        operations: [{ op: 'inspect', args: {} }]
      });
      assert.equal(inspected.result.observation.sceneDigest, seeded.result.observation.sceneDigest);
    } finally {
      await unlink(target).catch(() => {});
    }
  });
});

test('isolated script cannot copy-write a blend outside /tmp', { skip: !blenderAvailable }, async () => {
  await withRunner(async (runner) => {
    const target = path.join('/var/tmp', 'nyaninja-script-outside-' + Date.now() + '.blend');
    const { seeded, ran } = await runIsolated(
      runner,
      'bpy.ops.wm.save_as_mainfile(filepath=' + JSON.stringify(target) + ', copy=True)\nresult = {"saved": True}\n',
      'copy-outside'
    );
    try {
      assert.notEqual(ran.status, 'ok', ran.diagnostic || JSON.stringify(ran).slice(0, 500));
      assert.match(JSON.stringify(ran), /BLENDER_SCRIPT_SIDE_EFFECT/);
      assert.equal(existsSync(target), false);
      const inspected = await runner.run({
        schema: 'nyaninja/blender-bridge-request/v1',
        resumeBlend: 'assets/application/scene.blend',
        operations: [{ op: 'inspect', args: {} }]
      });
      assert.equal(inspected.result.observation.sceneDigest, seeded.result.observation.sceneDigest);
    } finally {
      await unlink(target).catch(() => {});
    }
  });
});

test('isolated script blocks a disallowed external file write and restores the scene', { skip: !blenderAvailable }, async () => {
  await withRunner(async (runner) => {
    const escape = path.join(tmpdir(), 'nyaninja-script-escape-' + Date.now() + '.blend');
    const seeded = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: seedScene
    });
    assert.equal(seeded.status, 'ok');
    const ran = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      expectedSceneDigest: seeded.result.observation.sceneDigest,
      operations: [
        { op: 'run_isolated_script', args: {
          path: 'assets/application/scripts/escape.py',
          source: 'bpy.ops.mesh.primitive_cube_add(location=(2, 0, 0))\nbpy.context.object.name = "Intruder"\nbpy.ops.wm.save_as_mainfile(filepath=' + JSON.stringify(escape) + ')\nresult = {"saved": True}\n'
        } },
        { op: 'inspect', args: {} }
      ]
    });
    assert.notEqual(ran.status, 'ok', JSON.stringify(ran).slice(0, 500));
    assert.match(JSON.stringify(ran), /BLENDER_SCRIPT_SIDE_EFFECT/);
    assert.equal(existsSync(escape), false);
    const inspected = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [{ op: 'inspect', args: {} }]
    });
    assert.equal(inspected.status, 'ok');
    assert.equal(inspected.result.observation.sceneDigest, seeded.result.observation.sceneDigest);
    assert.equal(objectNamed(inspected, 'Intruder'), null);
    assert.equal(objectNamed(inspected, 'Keeper') != null, true);
  });
});

test('prepare restores in-batch mutations and keeps distinct candidate identities', { skip: !blenderAvailable }, async () => {
  await withRunner(async (runner) => {
    const seeded = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: seedScene
    });
    const prepared = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      expectedSceneDigest: seeded.result.observation.sceneDigest,
      operations: [
        { op: 'transform', args: { name: 'Keeper', location: [0, 1.5, 0.2] } },
        { op: 'run_isolated_script', args: {
          path: 'assets/application/scripts/noop.py',
          transaction: 'prepare',
          source: 'result = {"ok": True}\n'
        } },
        { op: 'inspect', args: {} }
      ]
    });
    assert.equal(prepared.status, 'ok', JSON.stringify(prepared).slice(0, 500));
    assert.equal(objectNamed(prepared, 'Keeper').location[1], 1.5);

    const first = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [
        { op: 'run_isolated_script', args: {
          path: 'assets/application/scripts/shift.py',
          transaction: 'prepare',
          inputs: { dx: 0.2 },
          source: 'bpy.data.objects["Keeper"].location.x += inputs["dx"]\nresult = {"dx": inputs["dx"]}\n'
        } }
      ]
    });
    const second = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [
        { op: 'run_isolated_script', args: {
          path: 'assets/application/scripts/shift.py',
          transaction: 'prepare',
          inputs: { dx: 0.4 },
          source: 'bpy.data.objects["Keeper"].location.x += inputs["dx"]\nresult = {"dx": inputs["dx"]}\n'
        } }
      ]
    });
    const left = receipt(first, 'run_isolated_script');
    const right = receipt(second, 'run_isolated_script');
    assert.notEqual(left.candidateId, right.candidateId);
    const committed = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [
        { op: 'run_isolated_script', args: {
          path: 'assets/application/scripts/shift.py',
          transaction: 'commit',
          candidateId: left.candidateId,
          expectedCandidateSha256: left.candidateSha256,
          expectedBaselineSceneDigest: left.baselineSceneDigest
        } },
        { op: 'inspect', args: {} }
      ]
    });
    assert.equal(committed.status, 'ok', JSON.stringify(committed).slice(0, 500));
    assert.equal(committed.result.observation.sceneDigest, left.candidateSceneDigest);
  });
});

test('material color edits are reported as changed effects', { skip: !blenderAvailable }, async () => {
  await withRunner(async (runner) => {
    const seeded = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        ...seedScene.slice(0, 2),
        { op: 'add_material', args: { name: 'Clay', object: 'Keeper', color: [0.2, 0.2, 0.2] } },
        { op: 'save_blend', args: { path: 'assets/application/scene.blend' } },
        { op: 'inspect', args: {} }
      ]
    });
    const ran = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [
        { op: 'run_isolated_script', args: {
          path: 'assets/application/scripts/recolor.py',
          source: 'mat = bpy.data.materials["Clay"]\nmat.diffuse_color = (0.9, 0.1, 0.1, 1.0)\n'
        } }
      ]
    });
    assert.equal(ran.status, 'ok', JSON.stringify(ran).slice(0, 500));
    const script = receipt(ran, 'run_isolated_script');
    assert.equal(script.effects.objects.changed.includes('Keeper'), true);
    assert.equal(script.preservation.unchangedObjects.includes('Keeper'), false);
    assert.equal(script.effects.materials.changed.includes('Keeper'), true);
    void seeded;
  });
});

test('commit refuses revision drift and digest mismatch without re-executing the script', { skip: !blenderAvailable }, async () => {
  await withRunner(async (runner) => {
    const seeded = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: seedScene
    });
    const prepared = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      expectedSceneDigest: seeded.result.observation.sceneDigest,
      operations: [
        { op: 'run_isolated_script', args: {
          path: 'assets/application/scripts/prepare-arm.py',
          transaction: 'prepare',
          source: 'bpy.ops.mesh.primitive_cube_add(location=(0.7, 0, 0.3))\nbpy.context.object.name = "Arm"\nresult = {"added": "Arm"}\n'
        } },
        { op: 'inspect', args: {} }
      ]
    });
    assert.equal(prepared.status, 'ok', JSON.stringify(prepared).slice(0, 600));
    const candidate = receipt(prepared, 'run_isolated_script');
    assert.equal(candidate.committed, false);
    assert.equal(prepared.result.observation.sceneDigest, seeded.result.observation.sceneDigest);
    assert.equal(objectNamed(prepared, 'Arm'), null);

    const drifted = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [
        { op: 'transform', args: { name: 'Keeper', location: [0, 1.4, 0.2] } },
        { op: 'save_blend', args: { path: 'assets/application/scene.blend' } },
        { op: 'run_isolated_script', args: {
          path: 'assets/application/scripts/prepare-arm.py',
          transaction: 'commit',
          candidateId: candidate.candidateId,
          expectedCandidateSha256: candidate.candidateSha256,
          expectedBaselineSceneDigest: candidate.baselineSceneDigest
        } }
      ]
    });
    assert.notEqual(drifted.status, 'ok');
    assert.match(JSON.stringify(drifted), /BLENDER_SCENE_DIGEST_MISMATCH|BLENDER_COMMIT_SCENE_MISMATCH/);

    const restored = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: seedScene
    });
    const mismatch = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      expectedSceneDigest: restored.result.observation.sceneDigest,
      operations: [
        { op: 'run_isolated_script', args: {
          path: 'assets/application/scripts/prepare-arm.py',
          transaction: 'prepare',
          source: 'bpy.ops.mesh.primitive_cube_add(location=(0.7, 0, 0.3))\nbpy.context.object.name = "Arm"\n'
        } }
      ]
    });
    const fresh = receipt(mismatch, 'run_isolated_script');
    const badDigest = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      expectedSceneDigest: restored.result.observation.sceneDigest,
      operations: [
        { op: 'run_isolated_script', args: {
          path: 'assets/application/scripts/prepare-arm.py',
          transaction: 'commit',
          candidateId: fresh.candidateId,
          expectedCandidateSha256: '0'.repeat(64),
          expectedBaselineSceneDigest: fresh.baselineSceneDigest
        } }
      ]
    });
    assert.notEqual(badDigest.status, 'ok');
    assert.match(JSON.stringify(badDigest), /BLENDER_CANDIDATE_DIGEST_MISMATCH/);
  });
});

test('commit loads the verified candidate artifact from a non-deterministic script', { skip: !blenderAvailable }, async () => {
  await withRunner(async (runner) => {
    const seeded = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: seedScene
    });
    const source = 'import random\nbpy.ops.mesh.primitive_cube_add(location=(random.random(), 0, 0.3))\nbpy.context.object.name = "Jitter"\n';
    const prepared = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      expectedSceneDigest: seeded.result.observation.sceneDigest,
      operations: [
        { op: 'run_isolated_script', args: {
          path: 'assets/application/scripts/jitter.py',
          transaction: 'prepare',
          source
        } }
      ]
    });
    assert.equal(prepared.status, 'ok', JSON.stringify(prepared).slice(0, 500));
    const candidate = receipt(prepared, 'run_isolated_script');
    const committed = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      expectedSceneDigest: seeded.result.observation.sceneDigest,
      operations: [
        { op: 'run_isolated_script', args: {
          path: 'assets/application/scripts/jitter.py',
          transaction: 'commit',
          candidateId: candidate.candidateId,
          expectedCandidateSha256: candidate.candidateSha256,
          expectedBaselineSceneDigest: candidate.baselineSceneDigest
        } },
        { op: 'inspect', args: {} }
      ]
    });
    assert.equal(committed.status, 'ok', JSON.stringify(committed).slice(0, 500));
    const commitReceipt = receipt(committed, 'run_isolated_script');
    assert.equal(commitReceipt.committed, true);
    assert.equal(commitReceipt.reexecuted, false);
    assert.equal(commitReceipt.candidateSha256, candidate.candidateSha256);
    assert.equal(committed.result.observation.sceneDigest, candidate.candidateSceneDigest);
    const jitter = objectNamed(committed, 'Jitter');
    assert.equal(jitter != null, true);

    const blendPath = path.join(runner.workspace, 'assets/application/candidates', candidate.candidateId, 'candidate.blend');
    assert.equal(existsSync(blendPath + '.manifest.json'), true);
    await unlink(blendPath);
    const baselineAgain = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: seedScene
    });
    const restoredCommit = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      expectedSceneDigest: baselineAgain.result.observation.sceneDigest,
      operations: [
        { op: 'run_isolated_script', args: {
          path: 'assets/application/scripts/jitter.py',
          transaction: 'commit',
          candidateId: candidate.candidateId,
          expectedCandidateSha256: candidate.candidateSha256,
          expectedBaselineSceneDigest: baselineAgain.result.observation.sceneDigest
        } },
        { op: 'inspect', args: {} }
      ]
    });
    assert.equal(restoredCommit.status, 'ok', JSON.stringify(restoredCommit).slice(0, 500));
    assert.equal(receipt(restoredCommit, 'run_isolated_script').reexecuted, false);
    assert.equal(objectNamed(restoredCommit, 'Jitter') != null, true);

    const rerun = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [
        { op: 'run_isolated_script', args: {
          path: 'assets/application/scripts/jitter.py',
          transaction: 'prepare',
          source
        } }
      ]
    });
    const second = receipt(rerun, 'run_isolated_script');
    assert.notEqual(second.candidateSceneDigest, candidate.candidateSceneDigest);
    const existing = path.join(tmpdir(), 'nyaninja-preexisting-' + Date.now() + '.blend');
    await copyFile(path.join(runner.workspace, 'assets/application/scene.blend'), existing);
    const opened = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [
        { op: 'run_isolated_script', args: {
          path: 'assets/application/scripts/open-existing.py',
          source: 'bpy.ops.wm.open_mainfile(filepath=' + JSON.stringify(existing) + ')\n'
        } }
      ]
    });
    assert.notEqual(opened.status, 'ok');
    assert.equal(existsSync(existing), true);

    await writeFile(path.join(tmpdir(), 'nyaninja-txn-script-evidence.json'), JSON.stringify({
      baseline: seeded.result.observation.sceneDigest,
      prepared: candidate.candidateSceneDigest,
      committed: committed.result.observation.sceneDigest,
      rerun: second.candidateSceneDigest
    }, null, 2));
  });
});
