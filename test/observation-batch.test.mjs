import test from 'node:test';
import assert from 'node:assert/strict';
import { composeObservationBatch, formatObservationBatch, observationBatchEligibleForReuse, observationBatchRemainsIncomplete } from '../src/core/observation-batch.mjs';
import { composeObservationWorkingSet } from '../src/core/investigation-target.mjs';
import { composeMissionIntelligence, formatMissionIntelligence } from '../src/core/closed-loop-decision.mjs';

const commit = 'a'.repeat(40);
const other = 'b'.repeat(40);

function sourceReceipt({ id, path, content, commitSha = commit, hash, status = 'ok', cacheHit = false, coalesced = false, startLine = 1, endLine = 2 }) {
  return {
    id, seq: Number(id.replace(/\D/g, '') || 1), kind: 'tool', name: 'github_inspect_public_source', status,
    input: { repository: 'Neuralwiz/nyaninja', ref: commitSha, path, startLine },
    output: status === 'ok'
      ? {
        repository: 'Neuralwiz/nyaninja', commitSha, path, content, sourceRead: true,
        startLine, endLine, contentSha256: hash, cacheHit, coalesced
      }
      : { repository: 'Neuralwiz/nyaninja', commitSha, path, sourceRead: false, status: 'incomplete', reason: 'GITHUB_REPOSITORY_FILE_NOT_IN_SNAPSHOT' }
  };
}

test('same-SHA multi-file receipts compose one revision-pinned batch', () => {
  const batch = composeObservationBatch({
    receipts: [
      sourceReceipt({ id: 'r1', path: 'src/core/agent-loop.mjs', content: 'export async function runAgent', hash: '1'.repeat(64) }),
      sourceReceipt({ id: 'r2', path: 'src/core/journal.mjs', content: 'export function canonicalJson', hash: '2'.repeat(64), cacheHit: true })
    ],
    projectId: 'a'.repeat(32),
    missionId: 'mission-1',
    runId: 'run-1'
  });
  assert.equal(batch.schema, 'nyaninja/observation-batch/v1');
  assert.equal(batch.commitSha, commit);
  assert.equal(batch.revisionPinned, true);
  assert.equal(batch.status, 'complete');
  assert.equal(batch.files.length, 2);
  assert.equal(batch.files[0].contentSha256, '1'.repeat(64));
  assert.equal(batch.cache.hits, 1);
  assert.equal(batch.projectId, 'a'.repeat(32));
  assert.equal(batch.missionId, 'mission-1');
  assert.match(batch.batchDigest, /^[a-f0-9]{64}$/);
  assert.equal(batch.authority.outcomeVerification, 'not_run');
  assert.equal(observationBatchRemainsIncomplete(batch), false);
  const again = composeObservationBatch({
    receipts: [
      sourceReceipt({ id: 'r1', path: 'src/core/agent-loop.mjs', content: 'export async function runAgent', hash: '1'.repeat(64) }),
      sourceReceipt({ id: 'r2', path: 'src/core/journal.mjs', content: 'export function canonicalJson', hash: '2'.repeat(64), cacheHit: true })
    ],
    projectId: 'a'.repeat(32),
    missionId: 'mission-1',
    runId: 'run-1'
  });
  assert.equal(again.batchId, batch.batchId);
  assert.equal(again.batchDigest, batch.batchDigest);
});

test('a mixed revision cannot enter one pinned batch', () => {
  const batch = composeObservationBatch({
    receipts: [
      sourceReceipt({ id: 'r1', path: 'src/a.mjs', content: 'a', hash: '1'.repeat(64), commitSha: commit }),
      sourceReceipt({ id: 'r2', path: 'src/b.mjs', content: 'b', hash: '2'.repeat(64), commitSha: other })
    ],
    commitSha: commit
  });
  assert.equal(batch.files.length, 1);
  assert.equal(batch.files[0].path, 'src/a.mjs');
  const mixed = composeObservationBatch({
    receipts: [
      sourceReceipt({ id: 'r1', path: 'src/a.mjs', content: 'a', hash: '1'.repeat(64), commitSha: commit }),
      sourceReceipt({ id: 'r2', path: 'src/b.mjs', content: 'b', hash: '2'.repeat(64), commitSha: other })
    ]
  });
  assert.equal(mixed.status, 'revision_mismatch');
  assert.equal(mixed.commitSha, null);
  assert.equal(observationBatchRemainsIncomplete(mixed), true);
  assert.equal(observationBatchEligibleForReuse(mixed).eligible, false);
  assert.equal(observationBatchEligibleForReuse(mixed).reason, 'OBSERVATION_MIXED_OR_STALE_REVISION');
});

test('only complete revision-pinned observation batches are eligible for computational reuse', () => {
  const batch = composeObservationBatch({
    receipts: [
      sourceReceipt({ id: 'r1', path: 'src/core/agent-loop.mjs', content: 'export async function runAgent', hash: '1'.repeat(64) })
    ],
    projectId: 'a'.repeat(32),
    missionId: 'mission-1'
  });
  assert.equal(observationBatchEligibleForReuse(batch).eligible, true);
  const incomplete = composeObservationBatch({
    receipts: [sourceReceipt({ id: 'r2', path: 'src/missing.mjs', status: 'ok' })]
  });
  assert.equal(observationBatchEligibleForReuse(incomplete).eligible, false);
});

test('missing files stay incomplete and conflicting hashes fail closed', () => {
  const incomplete = composeObservationBatch({
    receipts: [
      sourceReceipt({ id: 'r1', path: 'src/core/agent-loop.mjs', content: 'ok', hash: '1'.repeat(64) }),
      sourceReceipt({ id: 'r2', path: 'src/missing.mjs', status: 'ok' })
    ]
  });
  assert.equal(incomplete.status, 'incomplete');
  assert.equal(incomplete.missingEvidence[0].path, 'src/missing.mjs');

  const conflict = composeObservationBatch({
    receipts: [
      sourceReceipt({ id: 'r1', path: 'src/core/agent-loop.mjs', content: 'first', hash: '1'.repeat(64) }),
      sourceReceipt({ id: 'r2', path: 'src/core/agent-loop.mjs', content: 'second', hash: '2'.repeat(64) })
    ]
  });
  assert.equal(conflict.status, 'conflict');
  assert.equal(conflict.conflicts[0].path, 'src/core/agent-loop.mjs');
  assert.equal(conflict.files.every(file => file.status === 'conflict'), true);
  const working = composeObservationWorkingSet({
    receipts: [
      sourceReceipt({ id: 'r1', path: 'src/core/agent-loop.mjs', content: 'first', hash: '1'.repeat(64) }),
      sourceReceipt({ id: 'r2', path: 'src/core/agent-loop.mjs', content: 'second', hash: '2'.repeat(64) })
    ]
  });
  assert.equal(working.retained.length, 0);
});

test('the model-facing intelligence includes the bounded observation batch', () => {
  const snapshot = composeMissionIntelligence({
    receipts: [
      sourceReceipt({ id: 'r1', path: 'src/core/agent-loop.mjs', content: 'export async function runAgent', hash: '1'.repeat(64) })
    ],
    goal: 'Läs src/core/agent-loop.mjs',
    projectId: 'a'.repeat(32),
    missionId: 'mission-1',
    runId: 'run-1'
  });
  assert.equal(snapshot.observationBatch.files[0].path, 'src/core/agent-loop.mjs');
  assert.match(formatMissionIntelligence(snapshot), /OBSERVATION BATCH/);
  assert.match(formatObservationBatch(snapshot.observationBatch), /src\/core\/agent-loop.mjs/);
  assert.equal(snapshot.verify.status, 'not_run');
  const again = composeMissionIntelligence({
    receipts: [
      sourceReceipt({ id: 'r1', path: 'src/core/agent-loop.mjs', content: 'export async function runAgent', hash: '1'.repeat(64) })
    ],
    goal: 'Läs src/core/agent-loop.mjs',
    projectId: 'a'.repeat(32),
    missionId: 'mission-1',
    runId: 'run-1'
  });
  assert.equal(again.decisionDigest, snapshot.decisionDigest);
});
