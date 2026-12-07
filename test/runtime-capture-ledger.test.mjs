import test from 'node:test';
import assert from 'node:assert/strict';
import { createRuntimeTriggeredCaptureBuffer } from '../src/reality/runtime-capture.mjs';
import { verifyRuntimeCapture } from '../src/reality/runtime-capture-verifier.mjs';
import { appendRuntimeCaptureEvidence } from '../src/reality/runtime-capture-ledger.mjs';
import { createEvidenceLedger, verifyEvidenceJournal } from '../src/core/evidence-ledger.mjs';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';

const digest = value => value.repeat(64);
function makeCapture() {
  const buffer = createRuntimeTriggeredCaptureBuffer({
    capacity: 8, preRollMs: 0, postRollMs: 10,
    maxFrameBytes: 64, maxRetainedBytes: 4096
  });
  const push = (tick, timestampMs, value) => {
    const data = new Uint8ClampedArray(16);
    data.fill(value);
    return buffer.push({
      tick, timestampMs,
      frame: { width: 2, height: 2, data },
      telemetry: {
        tick, timestampMs, renderer: { fps: 60 },
        engineXray: {
          mode: 'engine_truth', tick, timestampMs,
          snapshotSha256: digest('c'), overlaySha256: digest('d')
        },
        frameArtifact: {
          format: 'image/png', tick, timestampMs,
          sha256: digest('e'), byteLength: 128
        }
      }
    });
  };
  push(0, 0, 10);
  const trigger = {
    id: 'gate-anti-hit-0', code: 'ANTI_HIT_FAILURE', source: 'RuntimeStateGate',
    tick: 0, timestampMs: 0, eventSeq: 1, stateDigest: digest('a')
  };
  assert.equal(buffer.trigger(trigger).status, 'capturing');
  return push(1, 10, 20).completed[0];
}

test('runtime capture verifier recomputes frame and canonical evidence digests', () => {
  const capture = makeCapture();
  assert.equal(verifyRuntimeCapture(capture), true);
  const tampered = {
    ...capture,
    frames: capture.frames.map((frame, index) => index === 0
      ? { ...frame, data: new Uint8ClampedArray(frame.data).fill(99) }
      : frame)
  };
  assert.equal(verifyRuntimeCapture(tampered), false);
  assert.ok(capture.timeline.every(row => row.engineXray?.tick === row.tick));
  const mismatchedXray = {
    ...capture,
    timeline: capture.timeline.map((row, index) => index === 0
      ? { ...row, engineXray: { ...row.engineXray, tick: 99 } } : row)
  };
  assert.equal(verifyRuntimeCapture(mismatchedXray), false);
  assert.ok(capture.timeline.every(row => row.frameArtifact?.tick === row.tick));
  const mismatchedPng = {
    ...capture,
    timeline: capture.timeline.map((row, index) => index === 0
      ? { ...row, frameArtifact: { ...row.frameArtifact, tick: 99 } } : row)
  };
  assert.equal(verifyRuntimeCapture(mismatchedPng), false);
});

test('runtime capture appends to existing Evidence Ledger with gate, frame, input and timeline references', async () => {
  const capture = makeCapture();
  const journal = new RunJournal({ runId: 'runtime-capture-run', store: memoryJournalStore() });
  const ledger = createEvidenceLedger({ journal });
  const entry = await appendRuntimeCaptureEvidence({
    ledger, runId: 'runtime-capture-run', projectId: 'browser-game', missionId: 'mission-capture-1',
    environmentDigest: digest('b'), capture
  });
  assert.equal(entry.evidence.status, 'not_run');
  assert.equal(entry.evidence.missionId, 'mission-capture-1');
  assert.equal(entry.evidence.digests.artifact, capture.evidenceSha256);
  assert.ok(entry.evidence.references.some(ref => ref.kind === 'runtime-state-gate'));
  assert.ok(entry.evidence.references.some(ref => ref.kind === 'runtime-frame-set'));
  assert.ok(entry.evidence.references.some(ref => ref.kind === 'runtime-frame'));
  assert.ok(entry.evidence.references.some(ref => ref.kind === 'engine-xray-snapshot'));
  assert.ok(entry.evidence.references.some(ref => ref.kind === 'engine-xray-overlay'));
  assert.ok(entry.evidence.references.some(ref => ref.kind === 'runtime-frame-png'));
  const verified = await verifyEvidenceJournal(journal);
  assert.equal(verified.integrity, 'verified');
  assert.equal(verified.entriesChecked, 1);
  await assert.rejects(appendRuntimeCaptureEvidence({ ledger, runId: 'runtime-capture-run', projectId: 'browser-game', missionId: '', capture }), /RUNTIME_CAPTURE_LEDGER_INPUT_INVALID/);
});

test('runtime capture ledger rejects altered frame bytes and malformed evidence', async () => {
  const capture = makeCapture();
  const journal = new RunJournal({ runId: 'tamper-run', store: memoryJournalStore() });
  const ledger = createEvidenceLedger({ journal });
  const tampered = {
    ...capture,
    frames: capture.frames.map((frame, index) => index === 0
      ? { ...frame, data: new Uint8ClampedArray(frame.data).fill(77) }
      : frame)
  };
  await assert.rejects(appendRuntimeCaptureEvidence({
    ledger, runId: 'tamper-run', projectId: 'browser-game', capture: tampered
  }), /RUNTIME_CAPTURE_LEDGER_INPUT_INVALID/);
  assert.equal(journal.entries.length, 0);
});
