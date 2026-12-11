import test from 'node:test';
import assert from 'node:assert/strict';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { analyzeEchoTomography } from '../src/core/echo-tomography.mjs';

async function makeRun(index, failed, motif = true) {
  const runtime = createNyaNinjaRuntime({ runId: 'tomography-' + index, missionId: 'mission-' + index });
  const add = (kind, name, status) => runtime.journal.append({
    kind, name, status, input: { missionId: 'mission-' + index }
  });
  if (motif) {
    await add('tool', 'tool.browser_navigation', 'completed');
    await add('tool', 'tool.dom_snapshot', 'completed');
  } else {
    await add('workspace', 'workspace.read', 'completed');
    await add('workspace', 'workspace.inspect', 'completed');
  }
  const anchor = await add('verification', 'verification.result', failed ? 'failed' : 'completed');
  const snapshot = await runtime.getMissionDnaSnapshot({ missionId: 'mission-' + index });
  return { snapshot, anchorReceiptHash: anchor.hash, cohort: failed ? 'failed' : 'control', runtime };
}

test('Echo tomography finds motifs enriched in a caller-labelled failure cohort', async () => {
  const runs = [
    await makeRun(1, true), await makeRun(2, true), await makeRun(3, true),
    await makeRun(4, false, false), await makeRun(5, false, false), await makeRun(6, false, false)
  ];
  const result = analyzeEchoTomography({
    runs, context: { runtimeFamily: 'browser', taskType: 'navigation', toolchain: 'v1' },
    maxN: 2, minSupport: 2
  });
  assert.equal(result.schema, 'nyaninja/echo-tomography/v1');
  assert.equal(typeof runs[0].runtime.analyzeMissionEchoTomography, 'function');
  const motif = result.motifs.find(item => item.motif.includes('tool.browser_navigation'));
  assert.ok(motif);
  assert.equal(motif.failedSupport, 3);
  assert.equal(motif.controlSupport, 0);
  assert.equal(motif.enrichedInFailed, true);
  assert.equal(typeof motif.fdrQValue, 'number');
  assert.equal(Object.isFrozen(motif), true);
  assert.equal(result.cohortEvidence.length, 6);
  assert.equal(result.causalConclusion, 'not_asserted');
  assert.equal(result.repairAuthority, 'none');
  assert.equal(result.resonanceMemoryAdmission, 'not_authorized');
});

test('Echo tomography rejects unverified/tampered DNA, mismatched anchors and weak cohorts', async () => {
  const runs = [
    await makeRun(11, true), await makeRun(12, true),
    await makeRun(13, false, false), await makeRun(14, false, false)
  ];
  const context = { runtimeFamily: 'browser' };
  const evidenceRuns = runs.map(({ snapshot, anchorReceiptHash, cohort }) => ({ snapshot, anchorReceiptHash, cohort }));
  const tampered = structuredClone(evidenceRuns);
  tampered[0].snapshot.events[0].status = 'failed';
  assert.throws(() => analyzeEchoTomography({ runs: tampered, context }), /ECHO_TOMOGRAPHY_DNA_DIGEST_MISMATCH/);
  const mismatch = structuredClone(evidenceRuns);
  mismatch[0].anchorReceiptHash = mismatch[0].snapshot.events[0].receiptHash;
  assert.throws(() => analyzeEchoTomography({ runs: mismatch, context }), /ECHO_TOMOGRAPHY_ANCHOR_CONTEXT_MISMATCH/);
  assert.throws(() => analyzeEchoTomography({ runs: runs.slice(0, 3), context }), /ECHO_TOMOGRAPHY_RUN_COUNT_INVALID/);
});

test('Echo tomography requires exact context input and does not infer a context from events', async () => {
  const runs = [
    await makeRun(21, true), await makeRun(22, true),
    await makeRun(23, false, false), await makeRun(24, false, false)
  ];
  assert.throws(() => analyzeEchoTomography({ runs }), /ECHO_TOMOGRAPHY_CONTEXT_REQUIRED/);
});

test('Echo tomography rejects duplicated run evidence to prevent cohort inflation', async () => {
  const first = await makeRun(31, true);
  const runs = [first, { snapshot: first.snapshot, anchorReceiptHash: first.anchorReceiptHash, cohort: first.cohort }, await makeRun(32, false, false), await makeRun(33, false, false)];
  assert.throws(() => analyzeEchoTomography({ runs, context: { runtimeFamily: 'browser' } }),
    /ECHO_TOMOGRAPHY_DUPLICATE_SNAPSHOT/);
});
