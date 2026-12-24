import test from 'node:test';
import assert from 'node:assert/strict';
import {
  executeNamedFileInspection,
  namedFileInspectionEvidence,
  resolveNamedFileInspectionTarget
} from '../src/core/named-file-inspection.mjs';

const SHA = 'a'.repeat(40);

test('named repository and exact path resolve without guessing', () => {
  const ready = resolveNamedFileInspectionTarget('Read src/core/agent-loop.mjs in Neuralwiz/nyaninja');
  assert.equal(ready.ready, true);
  assert.equal(ready.repository, 'Neuralwiz/nyaninja');
  assert.equal(ready.path, 'src/core/agent-loop.mjs');
  const own = resolveNamedFileInspectionTarget('Läs src/runner/chat-policy.mjs i NyaNinja');
  assert.equal(own.ready, true);
  assert.equal(own.repositoryStatus, 'own_product');
});

test('unknown repository, basename, ambiguity and missing path stop the fast path', () => {
  assert.equal(resolveNamedFileInspectionTarget('Läs src/core/agent-loop.mjs').reason, 'REPOSITORY_UNKNOWN');
  assert.equal(resolveNamedFileInspectionTarget('Läs agent-loop.mjs i NyaNinja').reason, 'PATH_NOT_EXACT');
  assert.equal(resolveNamedFileInspectionTarget('Inspect Neuralwiz/nyaninja and Other/repo src/core/agent-loop.mjs').reason, 'REPOSITORY_AMBIGUOUS');
  assert.equal(resolveNamedFileInspectionTarget('Hur fungerar NyaNinjas chat?').reason, 'PATH_UNKNOWN');
  assert.equal(resolveNamedFileInspectionTarget('Läs src/core/agent-loop.mjs').guessRepository, false);
});

test('deterministic read pins SHA, hashes content and records the line range', async () => {
  const target = resolveNamedFileInspectionTarget('Read src/core/agent-loop.mjs in Neuralwiz/nyaninja');
  const result = await executeNamedFileInspection({
    target,
    diagnose: async ({ repository }) => ({ repository, visibility: 'public', publicRead: true, commitSha: SHA }),
    inspect: async ({ repository, path, ref }) => ({
      status: 'ok', repository, path, commitSha: ref, content: 'export function runAgent() {}',
      startLine: 1, endLine: 1, totalLines: 1, sourceRead: true, requestedPathRead: true
    })
  });
  assert.equal(result.status, 'read');
  assert.equal(result.evidence.commitSha, SHA);
  assert.equal(result.evidence.path, 'src/core/agent-loop.mjs');
  assert.equal(result.evidence.startLine, 1);
  assert.equal(result.evidence.endLine, 1);
  assert.match(result.evidence.contentSha256, /^[a-f0-9]{64}$/);
  assert.equal(result.evidence.modelRequired, true);
});

test('missing files, private denial and stale snapshots stay unread', async () => {
  const target = resolveNamedFileInspectionTarget('Read src/core/missing.mjs in Neuralwiz/nyaninja');
  const missing = await executeNamedFileInspection({
    target,
    diagnose: async () => ({ visibility: 'public', publicRead: true, commitSha: SHA }),
    inspect: async () => ({ status: 'incomplete', sourceRead: false, requestedPathRead: false, reason: 'GITHUB_REPOSITORY_FILE_NOT_IN_SNAPSHOT', commitSha: SHA })
  });
  assert.equal(missing.status, 'investigate');
  assert.equal(missing.evidence.sourceRead, false);

  const denied = await executeNamedFileInspection({
    target: resolveNamedFileInspectionTarget('Read src/secret.mjs in Private/repo'),
    diagnose: async () => ({ visibility: 'unavailable', publicRead: false, publicError: 'GITHUB_PUBLIC_REPOSITORY_UNAVAILABLE' }),
    inspect: async () => { throw new Error('inspect should not run'); }
  });
  assert.equal(denied.evidence.access, 'denied');
  assert.equal(denied.evidence.sourceRead, false);

  const stale = namedFileInspectionEvidence({
    repository: 'Neuralwiz/nyaninja',
    commitSha: 'b'.repeat(40),
    pinnedSha: SHA,
    path: 'src/core/agent-loop.mjs',
    content: 'stale',
    startLine: 1,
    endLine: 1,
    sourceRead: true
  });
  assert.equal(stale.stale, true);
  assert.equal(stale.sourceRead, false);
  assert.equal(stale.reason, 'STALE_SNAPSHOT');
});

test('repository, path and unpinned revision mismatches stay unread', () => {
  const repoMismatch = namedFileInspectionEvidence({
    repository: 'Other/repo',
    expectedRepository: 'Neuralwiz/nyaninja',
    commitSha: SHA,
    pinnedSha: SHA,
    path: 'src/core/agent-loop.mjs',
    expectedPath: 'src/core/agent-loop.mjs',
    content: 'export const loop = true;',
    startLine: 1,
    endLine: 1,
    sourceRead: true
  });
  assert.equal(repoMismatch.sourceRead, false);
  assert.equal(repoMismatch.reason, 'REPOSITORY_MISMATCH');
  assert.equal(repoMismatch.contentSha256, null);

  const pathMismatch = namedFileInspectionEvidence({
    repository: 'Neuralwiz/nyaninja',
    expectedRepository: 'Neuralwiz/nyaninja',
    commitSha: SHA,
    pinnedSha: SHA,
    path: 'src/core/chat-policy.mjs',
    expectedPath: 'src/core/agent-loop.mjs',
    content: 'export const loop = true;',
    startLine: 1,
    endLine: 1,
    sourceRead: true
  });
  assert.equal(pathMismatch.sourceRead, false);
  assert.equal(pathMismatch.reason, 'PATH_MISMATCH');

  const unpinned = namedFileInspectionEvidence({
    repository: 'Neuralwiz/nyaninja',
    expectedRepository: 'Neuralwiz/nyaninja',
    commitSha: SHA,
    path: 'src/core/agent-loop.mjs',
    expectedPath: 'src/core/agent-loop.mjs',
    content: 'export const loop = true;',
    startLine: 1,
    endLine: 1,
    sourceRead: true
  });
  assert.equal(unpinned.sourceRead, false);
  assert.equal(unpinned.reason, 'REVISION_UNKNOWN');
});

test('unknown revision stops instead of reading an unpinned branch tip', async () => {
  const result = await executeNamedFileInspection({
    target: resolveNamedFileInspectionTarget('Read src/core/agent-loop.mjs in Neuralwiz/nyaninja'),
    diagnose: async () => ({ visibility: 'public', publicRead: true, commitSha: null }),
    inspect: async () => { throw new Error('inspect should not run'); }
  });
  assert.equal(result.status, 'investigate');
  assert.equal(result.evidence.reason, 'REVISION_UNKNOWN');
});
