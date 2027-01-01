// Offline integration only. The Mission and Blender briefs are independent fixtures.
// Each exported GLB is imported into a fresh in-memory Godot project.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupBinding } from '../test/godot-binding-helper.mjs';

const root = await mkdtemp(join(tmpdir(), 'nyaninja-validation-'));
const scripts = dirname(fileURLToPath(import.meta.url));
const godot = process.env.GODOT_BIN || 'godot';
const report = { status: 'failed', liveChat: 'not_run', deployment: 'not_run', cases: [] };
console.log(root);
function run(name) {
  const output = execFileSync(process.execPath, [join(scripts, name)], {
    env: { ...process.env, NYANINJA_BLENDER_ARTIFACT_DIR: root },
    timeout: 600000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit']
  });
  return output.trim();
}

async function observe(id, receipt, clip, bone) {
  assert.equal(receipt.brief, id);
  const bytes = await readFile(join(root, id, 'assets/application/export.glb'));
  const hash = createHash('sha256').update(bytes).digest('hex');
  assert.equal(hash, receipt.glbSha256);
  assert.equal(hash, receipt.studio.sha256);
  const prefix = 'assets/construction/' + hash + '/';
  const engineFiles = new Map();
  for (const name of await readdir(join(root, id, prefix))) {
    engineFiles.set(prefix + name, await readFile(join(root, id, prefix, name), 'utf8'));
  }
  const { bind, hydrate, workspace, imported } = await setupBinding(bytes, undefined, engineFiles);
  assert.equal(imported.sha256, hash);
  const before = await workspace.getReferenceSnapshot();
  assert.equal((await bind({ candidateSha256: '0'.repeat(64) })).status, 'not_run');
  assert.deepEqual(await workspace.getReferenceSnapshot(), before);
  const result = (await bind()).bind;
  assert.equal(result.sha256, hash);
  assert.equal(result.sourceAssetId, imported.assetId);
  const { assets } = await hydrate();
  assert.equal(assets.length, 1);
  assert.equal(assets[0].path, result.path);
  assert.deepEqual(Buffer.from(assets[0].contentBase64, 'base64'), bytes);
  const dir = join(root, id + '-godot');
  for (const file of [...(await workspace.getReferenceSnapshot()).files, ...assets]) {
    const target = resolve(dir, file.path);
    assert.ok(target.startsWith(dir + sep));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, file.content ?? Buffer.from(file.contentBase64, 'base64'));
  }
  await writeFile(join(dir, 'observe.gd'), `extends SceneTree
func _initialize():
    observe.call_deferred()

func observe():
    quit(1)
    var scene = load(${JSON.stringify(result.resource)}).instantiate()
    root.add_child(scene)
    var player = scene.find_children("*", "AnimationPlayer", true, false)[0]
    var rig = scene.find_children("*", "Skeleton3D", true, false)[0]
    var mesh = scene.find_children("*", "MeshInstance3D", true, false)[0]
    var index = rig.find_bone("${bone}")
    if index < 0 or not player.has_animation("${clip}") or not mesh.mesh or mesh.get_node_or_null(mesh.skeleton) != rig:
        return
    player.play("${clip}")
    player.advance(0)
    var start = rig.get_bone_pose_rotation(index)
    player.advance(player.current_animation_length * 0.5)
    var angle = start.angle_to(rig.get_bone_pose_rotation(index))
    if angle > 0.01:
        print("OBSERVED_RADIANS=", angle)
        quit(0)
`);
  const execute = args => execFileSync(godot, ['--headless', '--path', dir, ...args],
    { timeout: 60000, encoding: 'utf8' });
  execute(['--import']);
  const output = execute(['--script', 'res://observe.gd']);
  const radians = Number(output.match(/^OBSERVED_RADIANS=([0-9.]+)$/m)?.[1]);
  assert.ok(radians > 0.01 && radians <= Math.PI);
  return { id, hash, clip, bone, radians, wrongHashRejected: true, gameplay: 'not_run' };
}

try {
  run('run-blender-creature-production.mjs');
  const receipt = JSON.parse(await readFile(join(root, 'receipt.json'), 'utf8'));
  assert.equal(receipt.status, 'passed');
  report.godot = execFileSync(godot, ['--version'], { encoding: 'utf8' }).trim();
  report.cases.push(await observe('brief-a', receipt.briefs.armored, 'Stride', 'limbFL'));
  report.cases.push(await observe('brief-b', receipt.briefs.lantern, 'Sway', 'shutterA'));
  const lines = run('run-mission-game-proof.mjs').split('\n');
  report.mission = lines.at(-1);
  // A resumed journal includes the initial build again.
  report.revisions = lines.filter(line => line.startsWith('{"revision":')).slice(-4).map(line => {
    const { revision, claims, quality } = JSON.parse(line);
    const { artifactDigest, baselineRevision, regressions, recommendation } = quality;
    return { revision, claims, artifactDigest, baselineRevision, regressions, recommendation };
  });
  assert.deepEqual(report.revisions.map(item => item.revision), [1, 2, 3, 4]);
  assert.match(report.mission, /^Verified two Worker requests/);
  report.status = 'passed';
} finally {
  await writeFile(join(root, 'validation.json'), JSON.stringify(report, null, 2));
  console.log(report);
}
