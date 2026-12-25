import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  REVISION_APPLY_SCRIPT,
  REVISION_EXTRACT_SCRIPT,
  assertPatchDoesNotModifyAcceptanceTests,
  assertPatchWriteScope,
  bindRevisionVerificationEvidence,
  createRevisionVerificationContract,
  parseUnifiedDiffPaths,
  resolveLaboratoryVerificationClaim,
  revisionVerificationLimits
} from '../src/core/laboratory-revision-verification.mjs';
import { createGitHubPublicRepositoryProvider } from '../src/runner/github-repository-provider.mjs';

const COMMIT = 'a'.repeat(40);

test('revision verification limits keep JSON staging at 500 files and raise only archive extract bounds', () => {
  const limits = revisionVerificationLimits();
  assert.equal(limits.jsonStagingMaxFiles, 500);
  assert.equal(limits.extractMaxFiles, 20_000);
  assert.equal(limits.fileMaxBytes, 2 * 1024 * 1024);
});

test('patch parser records adds, deletes, renames and rejects traversal', () => {
  const patch = [
    'diff --git a/src/core/example.mjs b/src/core/example.mjs',
    '--- a/src/core/example.mjs',
    '+++ b/src/core/example.mjs',
    'diff --git a/src/core/new.mjs b/src/core/new.mjs',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/src/core/new.mjs',
    'diff --git a/src/core/old.mjs b/src/core/old.mjs',
    'deleted file mode 100644',
    '--- a/src/core/old.mjs',
    '+++ /dev/null',
    'diff --git a/src/core/from.mjs b/src/core/to.mjs',
    'rename from src/core/from.mjs',
    'rename to src/core/to.mjs'
  ].join('\n');
  assert.deepEqual(parseUnifiedDiffPaths(patch), [
    'src/core/example.mjs', 'src/core/from.mjs', 'src/core/new.mjs', 'src/core/old.mjs', 'src/core/to.mjs'
  ]);
  assert.throws(() => parseUnifiedDiffPaths('diff --git a/../etc/passwd b/../etc/passwd\n'), /LABORATORY_PATCH_PATH_DENIED/);
  assert.equal(assertPatchWriteScope(['src/core/example.mjs'], ['src/core']), true);
  assert.throws(() => assertPatchWriteScope(['test/example.test.mjs'], ['src/core', 'test']), /PROTECTED_PATH/);
});

test('focused revision evidence cannot overclaim full verification or reuse a verdict identity', () => {
  const contract = createRevisionVerificationContract({
    candidateId: 'candidate-1',
    repository: 'Neuralwiz/nyaninja',
    commitSha: COMMIT,
    archiveSha256: 'b'.repeat(64),
    patchSha256: 'c'.repeat(64),
    allowedWritePaths: ['src/core'],
    acceptanceTests: ['test/example.test.mjs'],
    verificationScope: 'focused',
    missionId: 'mission-lab'
  });
  const evidence = {
    evaluatorId: 'NyaNinjaRepairSandbox',
    contractDigest: contract.digest,
    archiveSha256: contract.archiveSha256,
    patchSha256: contract.patchSha256,
    commitSha: contract.commitSha,
    verificationScope: 'focused',
    claimedFullVerification: true,
    baseTreeDigest: 'd'.repeat(64),
    candidateTreeDigest: 'e'.repeat(64),
    missionId: 'mission-lab',
    status: 'passed',
    testPassed: true,
    logsDigest: 'f'.repeat(64)
  };
  assert.equal(bindRevisionVerificationEvidence(contract, evidence).reason, 'LABORATORY_SCOPE_OVERCLAIM');
  const accepted = bindRevisionVerificationEvidence(contract, { ...evidence, claimedFullVerification: false });
  assert.equal(accepted.status, 'accepted');
  assert.equal(accepted.evidence.claimedFullVerification, false);
  const claim = resolveLaboratoryVerificationClaim({ verificationScope: 'focused' });
  assert.equal(claim.claimedFullVerification, false);
  assert.equal(resolveLaboratoryVerificationClaim({ verificationScope: 'affected' }).dependencyImpact, 'uncertain');
  assert.throws(() => resolveLaboratoryVerificationClaim({
    verificationScope: 'focused', claimedFullVerification: true
  }), /LABORATORY_SCOPE_OVERCLAIM/);
  assert.throws(() => assertPatchDoesNotModifyAcceptanceTests(
    ['test/example.test.mjs'], ['test/example.test.mjs']
  ), /LABORATORY_CONSTRUCTOR_MODIFIED_ACCEPTANCE_TESTS/);
});

test('public archive fetch binds the exact commit and never sends a token', async () => {
  const archive = Buffer.alloc(64, 7);
  const seen = [];
  const provider = createGitHubPublicRepositoryProvider({
    fetchImpl: async (url, init) => {
      seen.push({ url, headers: init.headers });
      if (String(url).includes('/tarball/')) {
        return new Response(archive, { status: 200, headers: { 'content-type': 'application/x-gzip' } });
      }
      if (String(url).endsWith('/repos/Neuralwiz/nyaninja')) {
        return Response.json({ id: 42, full_name: 'Neuralwiz/nyaninja', default_branch: 'main', private: false, visibility: 'public' });
      }
      if (String(url).includes('/commits/')) {
        return Response.json({ sha: COMMIT, commit: { tree: { sha: 'b'.repeat(40) } } });
      }
      return new Response('missing', { status: 404 });
    }
  });
  const fetched = await provider.fetchPublicArchive({ repository: 'Neuralwiz/nyaninja', commitSha: COMMIT });
  assert.equal(fetched.commitSha, COMMIT);
  assert.equal(fetched.sha256, createHash('sha256').update(archive).digest('hex'));
  assert.equal(seen.every(item => item.headers.authorization === undefined), true);
});

test('independent extract and patch apply recompute candidate identity from a trusted archive', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nyaninja-revision-'));
  const source = join(dir, 'src');
  await mkdir(join(source, 'pkg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'src', 'core'), { recursive: true });
  await writeFile(join(source, 'pkg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'src', 'core', 'example.mjs'), 'export const value = 1;\n');
  const archive = join(dir, 'base.tar.gz');
  const packed = spawnSync('tar', ['-czf', archive, '-C', source, 'pkg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa']);
  assert.equal(packed.status, 0);
  const root = '/tmp/nyaninja-repair-base-' + Date.now();
  const extracted = spawnSync('python3', ['-c', REVISION_EXTRACT_SCRIPT], {
    input: JSON.stringify({
      archivePath: archive, root, maxFiles: 20_000, maxBytes: 64 * 1024 * 1024, maxFileBytes: 2 * 1024 * 1024
    }),
    encoding: 'utf8'
  });
  assert.equal(extracted.status, 0, extracted.stderr);
  const base = JSON.parse(extracted.stdout.trim().split(/\n/).at(-1));
  assert.equal(base.written, 1);
  const candidateRoot = '/tmp/nyaninja-repair-' + Date.now();
  spawnSync('cp', ['-a', root, candidateRoot]);
  spawnSync('chmod', ['-R', 'u+w', candidateRoot]);
  const patch = [
    'diff --git a/src/core/example.mjs b/src/core/example.mjs',
    '--- a/src/core/example.mjs',
    '+++ b/src/core/example.mjs',
    '@@ -1 +1 @@',
    '-export const value = 1;',
    '+export const value = 2;',
    ''
  ].join('\n');
  const patchSha256 = createHash('sha256').update(patch).digest('hex');
  const applied = spawnSync('python3', ['-c', REVISION_APPLY_SCRIPT], {
    input: JSON.stringify({ root: candidateRoot, patch, patchSha256 }),
    encoding: 'utf8'
  });
  assert.equal(applied.status, 0, applied.stderr + applied.stdout);
  const candidate = JSON.parse(applied.stdout.trim().split(/\n/).at(-1));
  assert.notEqual(candidate.treeDigest, base.treeDigest);
  assert.equal(await readFile(join(candidateRoot, 'src/core/example.mjs'), 'utf8'), 'export const value = 2;\n');
  spawnSync('rm', ['-rf', root, candidateRoot]);
});

test('archive extract rejects symlinks and keeps binary files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nyaninja-revision-bin-'));
  const prefix = 'pkg-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  await mkdir(join(dir, prefix, 'src'), { recursive: true });
  await writeFile(join(dir, prefix, 'src', 'blob.bin'), Buffer.from([0, 1, 2, 255]));
  const archive = join(dir, 'bin.tar.gz');
  assert.equal(spawnSync('tar', ['-czf', archive, '-C', dir, prefix]).status, 0);
  const root = '/tmp/nyaninja-repair-base-bin-' + Date.now();
  const extracted = spawnSync('python3', ['-c', REVISION_EXTRACT_SCRIPT], {
    input: JSON.stringify({
      archivePath: archive, root, maxFiles: 20_000, maxBytes: 64 * 1024 * 1024, maxFileBytes: 2 * 1024 * 1024
    }),
    encoding: 'utf8'
  });
  assert.equal(extracted.status, 0, extracted.stderr);
  const receipt = JSON.parse(extracted.stdout.trim().split(/\n/).at(-1));
  assert.equal(receipt.written, 1);
  assert.equal(Object.hasOwn(receipt, 'files'), false);
  spawnSync('rm', ['-rf', root]);

  const symlinkDir = await mkdtemp(join(tmpdir(), 'nyaninja-revision-link-'));
  const linkPrefix = 'pkg-cccccccccccccccccccccccccccccccccccccccc';
  await mkdir(join(symlinkDir, linkPrefix), { recursive: true });
  await writeFile(join(symlinkDir, linkPrefix, 'target.txt'), 'ok\n');
  spawnSync('ln', ['-s', 'target.txt', join(symlinkDir, linkPrefix, 'alias.txt')]);
  const linkArchive = join(symlinkDir, 'link.tar.gz');
  assert.equal(spawnSync('tar', ['-czf', linkArchive, '-C', symlinkDir, linkPrefix]).status, 0);
  const linkRoot = '/tmp/nyaninja-repair-base-link-' + Date.now();
  const denied = spawnSync('python3', ['-c', REVISION_EXTRACT_SCRIPT], {
    input: JSON.stringify({
      archivePath: linkArchive, root: linkRoot, maxFiles: 20_000, maxBytes: 64 * 1024 * 1024, maxFileBytes: 2 * 1024 * 1024
    }),
    encoding: 'utf8'
  });
  spawnSync('rm', ['-rf', linkRoot]);
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr + denied.stdout, /STAGE_SYMLINK_DENIED/);
});

test('independent apply rejects a patch that changes a frozen acceptance test', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nyaninja-revision-test-'));
  const prefix = 'pkg-dddddddddddddddddddddddddddddddddddddddd';
  await mkdir(join(dir, prefix, 'test'), { recursive: true });
  await writeFile(join(dir, prefix, 'test', 'example.test.mjs'), 'export const value = 1;\n');
  const archive = join(dir, 'test.tar.gz');
  assert.equal(spawnSync('tar', ['-czf', archive, '-C', dir, prefix]).status, 0);
  const root = '/tmp/nyaninja-repair-base-test-' + Date.now();
  const extracted = spawnSync('python3', ['-c', REVISION_EXTRACT_SCRIPT], {
    input: JSON.stringify({
      archivePath: archive, root, maxFiles: 20_000, maxBytes: 64 * 1024 * 1024, maxFileBytes: 2 * 1024 * 1024
    }),
    encoding: 'utf8'
  });
  assert.equal(extracted.status, 0, extracted.stderr);
  const candidateRoot = '/tmp/nyaninja-repair-test-' + Date.now();
  spawnSync('cp', ['-a', root, candidateRoot]);
  spawnSync('chmod', ['-R', 'u+w', candidateRoot]);
  const patch = [
    'diff --git a/test/example.test.mjs b/test/example.test.mjs',
    '--- a/test/example.test.mjs',
    '+++ b/test/example.test.mjs',
    '@@ -1 +1 @@',
    '-export const value = 1;',
    '+export const value = 2;',
    ''
  ].join('\n');
  const applied = spawnSync('python3', ['-c', REVISION_APPLY_SCRIPT], {
    input: JSON.stringify({
      root: candidateRoot,
      patch,
      patchSha256: createHash('sha256').update(patch).digest('hex'),
      acceptanceTests: ['test/example.test.mjs']
    }),
    encoding: 'utf8'
  });
  spawnSync('rm', ['-rf', root, candidateRoot]);
  assert.notEqual(applied.status, 0);
  assert.match(applied.stderr + applied.stdout, /LABORATORY_CONSTRUCTOR_MODIFIED_ACCEPTANCE_TESTS/);
});
