import test from 'node:test';
import assert from 'node:assert/strict';
import { createVideoSamplingPlan, analyzeVideoFrames, createVideoFinding, appendVideoAnalysisEvidence } from '../src/reality/video-analysis.mjs';
import { createEvidenceLedger, verifyEvidenceJournal } from '../src/core/evidence-ledger.mjs';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';

function frame(timestampMs, pixelFn, width = 48, height = 36) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4, rgb = pixelFn(x, y);
    data[i] = rgb[0]; data[i + 1] = rgb[1]; data[i + 2] = rgb[2]; data[i + 3] = 255;
  }
  return { width, height, timestampMs, data };
}
const checker = (timestampMs, shift = 0, invert = false) => frame(timestampMs, (x, y) => {
  const on = ((Math.floor((x - shift) / 6) + Math.floor(y / 6)) % 2) === 0;
  const value = on !== invert ? 230 : 20;
  return [value, value, value];
});

test('sampling plan is deterministic, bounded and preserves event anchors', () => {
  const plan = createVideoSamplingPlan({ durationMs: 10000, intervalMs: 100, maxFrames: 12, eventTimesMs: [5000] });
  assert.equal(plan.requestedFrames.length, 12);
  assert.ok(plan.requestedFrames.some(frame => frame.timestampMs === 5000 && frame.reasons.includes('event')));
  assert.equal(plan.requestedFrames[0].timestampMs, 0);
  assert.equal(plan.requestedFrames.at(-1).timestampMs, 10000);
  assert.equal(plan.omittedFrames > 0, true);
  assert.throws(() => createVideoSamplingPlan({ durationMs: 1000, eventTimesMs: [200, 300, 400], maxFrames: 2 }), /VIDEO_EVENT_BUDGET_EXCEEDED/);
});

test('sampling plan stays bounded for very long videos without materializing every interval', () => {
  const plan = createVideoSamplingPlan({
    durationMs: 1_000_000_000,
    intervalMs: 1,
    maxFrames: 12,
    eventTimesMs: [500_000_000]
  });
  assert.equal(plan.selection, 'bounded_stratified');
  assert.equal(plan.requestedFrames.length, 12);
  assert.equal(plan.requestedFrames[0].timestampMs, 0);
  assert.equal(plan.requestedFrames.at(-1).timestampMs, 1_000_000_000);
  assert.ok(plan.requestedFrames.some(frame => frame.timestampMs === 500_000_000 && frame.reasons.includes('event')));
  assert.ok(plan.omittedFrames > 999_000_000);
  assert.throws(() => createVideoSamplingPlan({ durationMs: 1000, intervalMs: 0.5 }), /VIDEO_PLAN_INPUT_INVALID/);
});

test('video analysis emits deterministic frame hashes and temporal transitions', () => {
  const frames = [checker(0), checker(100, 1), checker(200, 2)];
  const a = analyzeVideoFrames({ frames }), b = analyzeVideoFrames({ frames });
  assert.equal(a.evidenceSha256, b.evidenceSha256);
  assert.equal(a.frames.length, 3);
  assert.equal(a.transitions.length, 2);
  assert.equal(a.frames[0].sha256.length, 64);
});

test('large scene changes are flagged as candidate cuts, not asserted facts', () => {
  const frames = [frame(0, () => [0,0,0]), frame(100, () => [255,255,255])];
  const result = analyzeVideoFrames({ frames });
  assert.equal(result.sceneCuts.length, 1);
  assert.equal(result.sceneCuts[0].timestampMs, 100);
});

test('frame order, dimensions and malformed RGBA fail closed', () => {
  assert.throws(() => analyzeVideoFrames({ frames: [frame(100, () => [0,0,0]), frame(100, () => [0,0,0])] }), /VIDEO_FRAME_ORDER_INVALID/);
  assert.throws(() => analyzeVideoFrames({ frames: [frame(0, () => [0,0,0]), frame(100, () => [0,0,0], 24, 24)] }), /VIDEO_FRAME_DIMENSIONS_MISMATCH/);
  assert.throws(() => analyzeVideoFrames({ frames: [frame(0, () => [0,0,0]), frame(100, () => [0,0,0])], maxTotalBytes: 4 }), /VIDEO_ANALYSIS_BYTE_BUDGET_EXCEEDED/);
  assert.throws(() => analyzeVideoFrames({ frames: [frame(0, () => [0,0,0]), { width: 1, height: 1, timestampMs: 100, data: new Uint8Array(2) }] }), /VIDEO_FRAME_INVALID/);
});

test('video analysis enforces bounded analysis grids and total work', () => {
  const frames = [frame(0, () => [0,0,0]), frame(100, () => [255,255,255])];
  assert.throws(() => analyzeVideoFrames({ frames, maxAnalysisWidth: 512 }), /VIDEO_ANALYSIS_INPUT_INVALID/);
  const manyFrames = Array.from({ length: 1400 }, (_, index) => frame(index, () => [index % 255, 0, 0], 48, 36));
  assert.throws(() => analyzeVideoFrames({ frames: manyFrames }), /VIDEO_ANALYSIS_WORK_BUDGET_EXCEEDED/);
});

test('findings distinguish measured observation from model interpretation and cite frame digests', () => {
  const analysis = analyzeVideoFrames({ frames: [frame(0, () => [0,0,0]), frame(100, () => [255,255,255])] });
  const observed = createVideoFinding({ code: 'SCENE_CHANGE', observation: 'Large pixel transition detected', frameIndices: [0,1], analysis });
  assert.equal(observed.epistemicStatus, 'observation_only');
  assert.equal(observed.evidence.length, 2);
  const hypothesis = createVideoFinding({ code: 'BOSS_PHASE', observation: 'Visual change detected', interpretation: 'May indicate a phase transition', frameIndices: [1], analysis });
  assert.equal(hypothesis.epistemicStatus, 'model_hypothesis');
  assert.throws(() => createVideoFinding({ code: 'BAD', observation: 'x', frameIndices: [9], analysis }), /VIDEO_FINDING_INPUT_INVALID/);
  const tampered = { ...analysis, frames: analysis.frames.map((item, index) => index ? item : { ...item, timestampMs: 999 }) };
  assert.throws(() => createVideoFinding({ code: 'TAMPERED', observation: 'changed digest binding', frameIndices: [0], analysis: tampered }), /VIDEO_FINDING_INPUT_INVALID/);
});


test('video analysis appends digest-linked observation to the existing evidence ledger', async () => {
  const analysis = analyzeVideoFrames({ frames: [frame(0, () => [0,0,0]), frame(100, () => [255,255,255])] });
  const journal = new RunJournal({ runId: 'video-run-1', store: memoryJournalStore() });
  const ledger = createEvidenceLedger({ journal });
  const appended = await appendVideoAnalysisEvidence({
    ledger, runId: 'video-run-1', projectId: 'game-project-1',
    mediaDigest: 'c'.repeat(64), environmentDigest: 'd'.repeat(64), analysis
  });
  assert.equal(appended.evidence.kind, 'observation');
  assert.equal(appended.evidence.status, 'not_run');
  assert.equal(appended.evidence.subject.id, analysis.evidenceSha256);
  assert.equal(appended.evidence.digests.artifact, 'c'.repeat(64));
  assert.equal(appended.evidence.references[0].digest, analysis.evidenceSha256);
  const verified = await verifyEvidenceJournal(journal);
  assert.equal(verified.integrity, 'verified');
  assert.equal(verified.entriesChecked, 1);
  const tampered = { ...analysis, frames: analysis.frames.map((item, index) => index ? item : { ...item, sha256: 'e'.repeat(64) }) };
  await assert.rejects(() => appendVideoAnalysisEvidence({
    ledger, runId: 'video-run-1', projectId: 'game-project-1',
    mediaDigest: 'c'.repeat(64), analysis: tampered
  }), /VIDEO_EVIDENCE_LEDGER_INPUT_INVALID/);
});

test('ledger integration rejects unbound or malformed video artifacts', async () => {
  const journal = new RunJournal({ runId: 'video-run-2', store: memoryJournalStore() });
  const ledger = createEvidenceLedger({ journal });
  await assert.rejects(() => appendVideoAnalysisEvidence({
    ledger, runId: 'video-run-2', projectId: 'game-project-1',
    mediaDigest: 'not-a-digest', analysis: {}
  }), /VIDEO_EVIDENCE_LEDGER_INPUT_INVALID/);
  assert.equal(journal.entries.length, 0);
});
