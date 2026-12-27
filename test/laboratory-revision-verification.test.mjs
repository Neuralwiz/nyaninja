import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  REVISION_APPLY_SCRIPT,
  REVISION_COPY_SCRIPT,
  REVISION_EXTRACT_SCRIPT,
  REVISION_TREE_SCRIPT,
  assertPatchDoesNotModifyAcceptanceTests,
  assertPatchWriteScope,
  bindRevisionVerificationEvidence,
  classifyUnifiedDiff,
  createRevisionVerificationContract,
  parseUnifiedDiffPaths,
  resolveLaboratoryVerificationClaim,
  revisionVerificationLimits
} from '../src/core/laboratory-revision-verification.mjs';
import { createGitHubPublicRepositoryProvider } from '../src/runner/github-repository-provider.mjs';

const COMMIT = 'a'.repeat(40);
const TREE = 'b'.repeat(40);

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
  assert.equal(assertPatchWriteScope(['test/example.test.mjs'], ['src/core', 'test']), true);
  assert.throws(() => assertPatchWriteScope(['wrangler.jsonc'], ['src/core', 'test', 'wrangler.jsonc']), /PROTECTED_PATH|OUTSIDE_ALLOWED_WRITE_PATHS/);
  const classified = classifyUnifiedDiff(patch);
  assert.deepEqual(classified.present, ['src/core/example.mjs', 'src/core/new.mjs', 'src/core/to.mjs']);
  assert.deepEqual(classified.deleted, ['src/core/from.mjs', 'src/core/old.mjs']);
});

test('focused revision evidence cannot overclaim full verification or reuse a verdict identity', () => {
  const contract = createRevisionVerificationContract({
    candidateId: 'candidate-1',
    repository: 'Neuralwiz/nyaninja',
    commitSha: COMMIT,
    treeSha: TREE,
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
    treeSha: contract.treeSha,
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
  assert.equal(accepted.evidence.treeSha, TREE);
  assert.equal(accepted.evidence.archiveProvenance, 'github-public-commit-tarball');
  assert.equal(bindRevisionVerificationEvidence(contract, { ...evidence, claimedFullVerification: false, treeSha: 'c'.repeat(40) }).reason, 'LABORATORY_EVIDENCE_MISMATCH');
  assert.equal(bindRevisionVerificationEvidence(contract, {
    ...evidence, claimedFullVerification: false, evaluatorId: 'NyaNinjaExecutionAgent'
  }).reason, 'LABORATORY_EVALUATOR_MISMATCH');
  const claim = resolveLaboratoryVerificationClaim({ verificationScope: 'focused' });
  assert.equal(claim.claimedFullVerification, false);
  assert.equal(resolveLaboratoryVerificationClaim({ verificationScope: 'affected' }).dependencyImpact, 'uncertain');
  assert.throws(() => resolveLaboratoryVerificationClaim({
    verificationScope: 'focused', claimedFullVerification: true
  }), /LABORATORY_SCOPE_OVERCLAIM/);
  assert.equal(assertPatchDoesNotModifyAcceptanceTests(
    ['test/example.test.mjs'], ['test/example.test.mjs']
  ), true);
  assert.throws(() => assertPatchDoesNotModifyAcceptanceTests(
    ['src/core/agent-loop.mjs'], ['src/core/agent-loop.mjs']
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
  assert.equal(fetched.treeSha, TREE);
  assert.equal(fetched.provenance, 'github-public-commit-tarball');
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
    input: JSON.stringify({
      root: candidateRoot, patch, patchSha256,
      presentPaths: ['src/core/example.mjs'], deletedPaths: []
    }),
    encoding: 'utf8'
  });
  assert.equal(applied.status, 0, applied.stderr + applied.stdout);
  const candidate = JSON.parse(applied.stdout.trim().split(/\n/).at(-1));
  assert.notEqual(candidate.treeDigest, base.treeDigest);
  assert.equal(await readFile(join(candidateRoot, 'src/core/example.mjs'), 'utf8'), 'export const value = 2;\n');
  const rehashed = spawnSync('python3', ['-c', REVISION_TREE_SCRIPT], {
    input: JSON.stringify({ root }),
    encoding: 'utf8'
  });
  assert.equal(rehashed.status, 0, rehashed.stderr);
  assert.equal(JSON.parse(rehashed.stdout.trim().split(/\n/).at(-1)).treeDigest, base.treeDigest);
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

test('independent apply accepts a hashed patch that updates an ordinary product acceptance test', async () => {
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
  assert.equal(applied.status, 0, applied.stderr + applied.stdout);
  assert.match(applied.stdout, /acceptanceTestHashes/);
});

test('archive extract rejects hardlinks, traversal and unexpected file types', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nyaninja-revision-adv-'));
  const prefix = 'pkg-eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
  await mkdir(join(dir, prefix), { recursive: true });
  await writeFile(join(dir, prefix, 'target.txt'), 'ok\n');
  spawnSync('ln', [join(dir, prefix, 'target.txt'), join(dir, prefix, 'alias.txt')]);
  const hardArchive = join(dir, 'hard.tar.gz');
  assert.equal(spawnSync('tar', ['-czf', hardArchive, '-C', dir, prefix]).status, 0);
  const hardRoot = '/tmp/nyaninja-repair-base-hard-' + Date.now();
  const hard = spawnSync('python3', ['-c', REVISION_EXTRACT_SCRIPT], {
    input: JSON.stringify({
      archivePath: hardArchive, root: hardRoot, maxFiles: 20_000, maxBytes: 64 * 1024 * 1024, maxFileBytes: 2 * 1024 * 1024
    }),
    encoding: 'utf8'
  });
  spawnSync('rm', ['-rf', hardRoot]);
  assert.notEqual(hard.status, 0);
  assert.match(hard.stderr + hard.stdout, /STAGE_SYMLINK_DENIED/);

  const traversalRoot = '/tmp/nyaninja-repair-base-trav-' + Date.now();
  const traversalArchive = join(dir, 'trav.tar.gz');
  const packed = spawnSync('python3', ['-c', [
    'import tarfile, io, sys',
    'archive = tarfile.open(sys.argv[1], "w:gz")',
    'ok = tarfile.TarInfo("pkg/ok.txt")',
    'ok_data = b"ok\\n"',
    'ok.size = len(ok_data)',
    'archive.addfile(ok, io.BytesIO(ok_data))',
    'info = tarfile.TarInfo("pkg/../../escape.txt")',
    'data = b"nope\\n"',
    'info.size = len(data)',
    'archive.addfile(info, io.BytesIO(data))',
    'archive.close()'
  ].join('\n'), traversalArchive], { encoding: 'utf8' });
  assert.equal(packed.status, 0, packed.stderr);
  const traversal = spawnSync('python3', ['-c', REVISION_EXTRACT_SCRIPT], {
    input: JSON.stringify({
      archivePath: traversalArchive, root: traversalRoot, maxFiles: 20_000, maxBytes: 64 * 1024 * 1024, maxFileBytes: 2 * 1024 * 1024
    }),
    encoding: 'utf8'
  });
  spawnSync('rm', ['-rf', traversalRoot]);
  assert.notEqual(traversal.status, 0);
  assert.match(traversal.stderr + traversal.stdout, /STAGE_PATH_DENIED/);

  const fifoPrefix = 'pkg-ffffffffffffffffffffffffffffffffffffffff';
  await mkdir(join(dir, fifoPrefix), { recursive: true });
  spawnSync('mkfifo', [join(dir, fifoPrefix, 'pipe')]);
  const fifoArchive = join(dir, 'fifo.tar.gz');
  assert.equal(spawnSync('tar', ['-czf', fifoArchive, '-C', dir, fifoPrefix]).status, 0);
  const fifoRoot = '/tmp/nyaninja-repair-base-fifo-' + Date.now();
  const fifo = spawnSync('python3', ['-c', REVISION_EXTRACT_SCRIPT], {
    input: JSON.stringify({
      archivePath: fifoArchive, root: fifoRoot, maxFiles: 20_000, maxBytes: 64 * 1024 * 1024, maxFileBytes: 2 * 1024 * 1024
    }),
    encoding: 'utf8'
  });
  spawnSync('rm', ['-rf', fifoRoot]);
  assert.notEqual(fifo.status, 0);
  assert.match(fifo.stderr + fifo.stdout, /STAGE_SYMLINK_DENIED|STAGE_TYPE_DENIED/);
});

test('cached extract reuse requires a matching recomputed tree digest', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nyaninja-revision-cache-'));
  const prefix = 'pkg-1111111111111111111111111111111111111111';
  await mkdir(join(dir, prefix, 'src'), { recursive: true });
  await writeFile(join(dir, prefix, 'src', 'example.mjs'), 'export const value = 1;\n');
  const archive = join(dir, 'cache.tar.gz');
  assert.equal(spawnSync('tar', ['-czf', archive, '-C', dir, prefix]).status, 0);
  const root = '/tmp/nyaninja-repair-base-cache-' + Date.now();
  const extracted = spawnSync('python3', ['-c', REVISION_EXTRACT_SCRIPT], {
    input: JSON.stringify({
      archivePath: archive, root, maxFiles: 20_000, maxBytes: 64 * 1024 * 1024, maxFileBytes: 2 * 1024 * 1024
    }),
    encoding: 'utf8'
  });
  assert.equal(extracted.status, 0, extracted.stderr);
  const original = JSON.parse(extracted.stdout.trim().split(/\n/).at(-1)).treeDigest;
  spawnSync('chmod', ['-R', 'u+w', root]);
  await writeFile(join(root, 'src', 'example.mjs'), 'export const value = 9;\n');
  const rehashed = spawnSync('python3', ['-c', REVISION_TREE_SCRIPT], {
    input: JSON.stringify({ root }),
    encoding: 'utf8'
  });
  spawnSync('rm', ['-rf', root]);
  assert.equal(rehashed.status, 0, rehashed.stderr);
  assert.notEqual(JSON.parse(rehashed.stdout.trim().split(/\n/).at(-1)).treeDigest, original);
});

test('copy and apply cannot mutate the cached base extract', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nyaninja-revision-base-'));
  const prefix = 'pkg-2222222222222222222222222222222222222222';
  await mkdir(join(dir, prefix, 'src', 'core'), { recursive: true });
  await writeFile(join(dir, prefix, 'src', 'core', 'example.mjs'), 'export const value = 1;\n');
  const archive = join(dir, 'base.tar.gz');
  assert.equal(spawnSync('tar', ['-czf', archive, '-C', dir, prefix]).status, 0);
  const root = '/tmp/nyaninja-repair-base-lock-' + Date.now();
  const extracted = spawnSync('python3', ['-c', REVISION_EXTRACT_SCRIPT], {
    input: JSON.stringify({
      archivePath: archive, root, maxFiles: 20_000, maxBytes: 64 * 1024 * 1024, maxFileBytes: 2 * 1024 * 1024
    }),
    encoding: 'utf8'
  });
  assert.equal(extracted.status, 0, extracted.stderr);
  const copied = spawnSync('python3', ['-c', REVISION_COPY_SCRIPT], {
    input: JSON.stringify({ source: root, root: root + '-copy' }),
    encoding: 'utf8'
  });
  const patch = [
    'diff --git a/src/core/example.mjs b/src/core/example.mjs',
    '--- a/src/core/example.mjs',
    '+++ b/src/core/example.mjs',
    '@@ -1 +1 @@',
    '-export const value = 1;',
    '+export const value = 2;',
    ''
  ].join('\n');
  const applied = spawnSync('python3', ['-c', REVISION_APPLY_SCRIPT], {
    input: JSON.stringify({
      root,
      patch,
      patchSha256: createHash('sha256').update(patch).digest('hex'),
      presentPaths: ['src/core/example.mjs']
    }),
    encoding: 'utf8'
  });
  spawnSync('rm', ['-rf', root, root + '-copy']);
  assert.notEqual(copied.status, 0);
  assert.match(copied.stderr + copied.stdout, /STAGE_ROOT_DENIED/);
  assert.notEqual(applied.status, 0);
  assert.match(applied.stderr + applied.stdout, /STAGE_ROOT_DENIED/);
});

test('independent apply rejects an incomplete candidate tree', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nyaninja-revision-incomplete-'));
  const prefix = 'pkg-3333333333333333333333333333333333333333';
  await mkdir(join(dir, prefix, 'src', 'core'), { recursive: true });
  await writeFile(join(dir, prefix, 'src', 'core', 'example.mjs'), 'export const value = 1;\n');
  const archive = join(dir, 'incomplete.tar.gz');
  assert.equal(spawnSync('tar', ['-czf', archive, '-C', dir, prefix]).status, 0);
  const root = '/tmp/nyaninja-repair-base-inc-' + Date.now();
  const extracted = spawnSync('python3', ['-c', REVISION_EXTRACT_SCRIPT], {
    input: JSON.stringify({
      archivePath: archive, root, maxFiles: 20_000, maxBytes: 64 * 1024 * 1024, maxFileBytes: 2 * 1024 * 1024
    }),
    encoding: 'utf8'
  });
  assert.equal(extracted.status, 0, extracted.stderr);
  const candidateRoot = '/tmp/nyaninja-repair-inc-' + Date.now();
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
  const applied = spawnSync('python3', ['-c', REVISION_APPLY_SCRIPT], {
    input: JSON.stringify({
      root: candidateRoot,
      patch,
      patchSha256: createHash('sha256').update(patch).digest('hex'),
      presentPaths: ['src/core/missing.mjs']
    }),
    encoding: 'utf8'
  });
  spawnSync('rm', ['-rf', root, candidateRoot]);
  assert.notEqual(applied.status, 0);
  assert.match(applied.stderr + applied.stdout, /LABORATORY_PATCH_INCOMPLETE/);
});
