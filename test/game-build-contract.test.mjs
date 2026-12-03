import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  createGameBuildContract, verifyGameBuildContract,
  createGameArtifactManifest, verifyGameArtifactManifest
} from '../src/runner/game-build-contract.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const snapshot = {
  snapshotId: 'a'.repeat(32),
  revision: 12,
  manifestSha256: sha('immutable project snapshot')
};
function contract(overrides = {}) {
  return createGameBuildContract({
    projectId: 'game-project-1',
    sourceSnapshot: snapshot,
    lockfileSha256: sha('package-lock'),
    ...overrides
  });
}
function files() {
  return [
    { path: 'dist/index.html', mediaType: 'text/html', sizeBytes: 240, sha256: sha('html'), role: 'entrypoint' },
    { path: 'dist/assets/hero.png', mediaType: 'image/png', sizeBytes: 1024, sha256: sha('png bytes'), role: 'asset' },
    { path: 'dist/assets/boss.glb', mediaType: 'model/gltf-binary', sizeBytes: 4096, sha256: sha('glb bytes'), role: 'asset' },
    { path: 'dist/assets/music.ogg', mediaType: 'audio/ogg', sizeBytes: 2048, sha256: sha('ogg bytes'), role: 'asset' }
  ];
}

test('build contract binds project, immutable source snapshot, lockfile and renderer fallback policy', () => {
  const value = contract();
  assert.equal(verifyGameBuildContract(value), true);
  assert.equal(verifyGameBuildContract(value, { projectId: 'another-project' }), false);
  assert.equal(verifyGameBuildContract(value, { sourceSnapshot: { ...snapshot, revision: 13 } }), false);
  assert.deepEqual(value.build.argv, ['npm', 'run', 'build']);
  assert.deepEqual(value.dependencies.installArgv, ['npm', 'ci']);
  assert.equal(value.rendering.preferred, 'webgpu-preferred');
  assert.equal(value.rendering.fallback, 'webgl2');
});

test('artifact manifest inventories real binary outputs and binds them to the exact build contract', () => {
  const build = contract();
  const manifest = createGameArtifactManifest({ contract: build, files: files() });
  assert.equal(manifest.fileCount, 4);
  assert.equal(manifest.totalBytes, 7408);
  assert.equal(manifest.entrypoint, 'dist/index.html');
  assert.equal(verifyGameArtifactManifest(manifest, { contract: build }), true);
  assert.equal(verifyGameArtifactManifest(manifest, { contract: build, expectedArtifactSha256: sha('wrong') }), false);
});

test('artifact manifest rejects missing entrypoint, path traversal and duplicate portable paths', () => {
  const build = contract();
  assert.throws(() => createGameArtifactManifest({
    contract: build, files: files().filter(file => file.role !== 'entrypoint')
  }), /GAME_ARTIFACT_ENTRYPOINT_MISSING/);
  assert.throws(() => createGameArtifactManifest({
    contract: build, files: [...files(), { ...files()[1], path: 'dist/../escape.png' }]
  }), /GAME_ARTIFACT_FILE_INVALID/);
  assert.throws(() => createGameArtifactManifest({
    contract: build, files: [...files(), { ...files()[1], path: 'dist/ASSETS/HERO.PNG' }]
  }), /GAME_ARTIFACT_PATH_COLLISION/);
});

test('artifact manifest rejects mutated metadata, over-budget output and untrusted renderer requirements', () => {
  const build = contract({ maxArtifactBytes: 4096 });
  assert.throws(() => createGameArtifactManifest({ contract: build, files: files() }), /GAME_ARTIFACT_BUDGET_EXCEEDED/);
  const original = createGameArtifactManifest({ contract: contract(), files: files() });
  const tampered = { ...original, totalBytes: original.totalBytes + 1 };
  assert.equal(verifyGameArtifactManifest(tampered, { contract: contract() }), false);
  assert.throws(() => contract({ rendering: { preferred: 'webgpu', fallback: 'webgl2', required: true } }), /GAME_BUILD_RENDERER_POLICY_INVALID/);
});

test('build contract rejects unknown package manager and malformed lockfile digest', () => {
  assert.throws(() => contract({ packageManager: 'unknown' }), /GAME_BUILD_PACKAGE_MANAGER_UNSUPPORTED/);
  assert.throws(() => contract({ lockfileSha256: 'not-a-digest' }), /GAME_BUILD_LOCKFILE_DIGEST_INVALID/);
});
