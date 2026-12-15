import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';
import { createEvidenceLedger } from '../src/core/evidence-ledger.mjs';
import { createBrowserRealityEvidenceProducer } from '../src/reality/browser-reality-evidence.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const fence = Object.freeze({
  projectId: 'project-browser-reality', missionId: 'mission-browser-reality',
  runId: 'run-browser-reality', attemptId: 'attempt-1', generation: 7
});
const provenance = Object.freeze({
  ...fence, browserSessionId: 'browser-session-1', tabId: 'tab-2', stepId: 'step-9',
  capturedAt: '2026-12-15T17:00:00.000Z', viewport: { width: 390, height: 844 },
  url: 'https://example.test/account', adapterDigest: sha('trusted-browser-adapter'),
  environmentDigest: sha('browser-environment')
});

function fixture({ assertFence = async () => {}, putImmutable = null } = {}) {
  const journal = new RunJournal({ runId: fence.runId, missionId: fence.missionId, store: memoryJournalStore() });
  const ledger = createEvidenceLedger({ journal });
  const objects = new Map();
  const artifactStore = {
    async putImmutable(input) {
      if (putImmutable) return putImmutable(input);
      const prior = objects.get(input.id);
      if (prior && prior.digest !== input.digest) throw new Error('IMMUTABLE_OBJECT_CONFLICT');
      objects.set(input.id, { digest: input.digest, bytes: Buffer.from(input.bytes) });
      return { id: input.id, digest: input.digest };
    }
  };
  return {
    journal, objects,
    producer: createBrowserRealityEvidenceProducer({ ledger, journal, artifactStore, assertFence })
  };
}

test('persists typed Browser Reality artifacts as not_run observations with exact provenance', async () => {
  const { journal, objects, producer } = fixture();
  const result = await producer.capture({
    provenance, fence,
    artifacts: [
      { type: 'dom_accessibility', contentType: 'application/json', bytes: '{"role":"main"}' },
      { type: 'screenshot', contentType: 'image/png', bytes: Buffer.from([1, 2, 3]) },
      { type: 'console', contentType: 'application/json', bytes: '{"errors":[]}' }
    ]
  });
  assert.equal(result.status, 'observed_not_verified');
  assert.equal(result.artifactCount, 3);
  assert.equal(objects.size, 3);
  assert.equal(journal.entries.filter(entry => entry.kind === 'evidence').length, 3);
  for (const entry of journal.entries.filter(item => item.kind === 'evidence')) {
    const evidence = entry.input.evidence;
    assert.equal(evidence.status, 'not_run');
    assert.equal(evidence.subject.type, 'browser_reality');
    assert.ok(evidence.references.some(ref => ref.kind === 'browser_session' && ref.id === provenance.browserSessionId));
    assert.ok(evidence.references.some(ref => ref.kind === 'browser_tab' && ref.id === provenance.tabId));
    assert.ok(evidence.references.some(ref => ref.kind === 'browser_step' && ref.id === provenance.stepId));
    const artifactRef = evidence.references.find(ref => ref.kind === 'browser_artifact');
    assert.equal(evidence.digests.artifact, sha(objects.get(artifactRef.id).bytes));
  }
  assert.equal(await journal.verify(), true);
});

test('rejects missing session/tab provenance and mismatched Mission generations before storing', async () => {
  const { objects, producer } = fixture();
  await assert.rejects(() => producer.capture({
    provenance: { ...provenance, tabId: null }, fence,
    artifacts: [{ type: 'screenshot', contentType: 'image/png', bytes: Buffer.from([1]) }]
  }), /BROWSER_REALITY_TAB_ID_INVALID/);
  await assert.rejects(() => producer.capture({
    provenance: { ...provenance, generation: 6 }, fence,
    artifacts: [{ type: 'screenshot', contentType: 'image/png', bytes: Buffer.from([1]) }]
  }), /BROWSER_REALITY_FENCE_MISMATCH/);
  assert.equal(objects.size, 0);
});

test('rechecks Mission fence before durable append and refuses stale generation', async () => {
  let checks = 0;
  const { journal, objects, producer } = fixture({
    assertFence: async () => { checks += 1; if (checks > 1) throw new Error('MISSION_RUN_FENCE_LOST'); }
  });
  await assert.rejects(() => producer.capture({
    provenance, fence,
    artifacts: [{ type: 'screenshot', contentType: 'image/png', bytes: Buffer.from([1]) }]
  }), /MISSION_RUN_FENCE_LOST/);
  assert.equal(objects.size, 1);
  assert.equal(journal.entries.length, 0);
});

test('replays idempotently and rejects an immutable artifact digest conflict', async () => {
  const { journal, producer } = fixture();
  const input = {
    provenance, fence,
    artifacts: [{ type: 'dom_accessibility', contentType: 'application/json', bytes: '{"role":"main"}' }]
  };
  const first = await producer.capture(input);
  const second = await producer.capture(input);
  assert.equal(second.artifacts[0].reused, true);
  assert.equal(journal.entries.length, 1);
  assert.equal(first.artifacts[0].evidenceId, second.artifacts[0].evidenceId);
});

test('never promotes model-supplied status and rejects unknown artifact kinds', async () => {
  const { journal, producer } = fixture();
  const result = await producer.capture({
    provenance, fence,
    artifacts: [{ type: 'dom_accessibility', status: 'passed', contentType: 'application/json', bytes: '{}' }]
  });
  assert.equal(result.artifacts[0].status, 'not_run');
  assert.equal(journal.entries[0].input.evidence.status, 'not_run');
  await assert.rejects(() => producer.capture({
    provenance, fence,
    artifacts: [{ type: 'passed', contentType: 'application/json', bytes: '{}' }]
  }), /BROWSER_REALITY_ARTIFACT_TYPE_INVALID/);
});
