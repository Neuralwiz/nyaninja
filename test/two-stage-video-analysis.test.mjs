import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createVideoAdapterCapabilities, createVideoFrameManifest
} from '../src/reality/video-frame-manifest.mjs';
import { createEvidenceLedger, verifyEvidenceJournal } from '../src/core/evidence-ledger.mjs';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';
import { runTwoStageVideoAnalysis } from '../src/adapters/video/two-stage-analysis.mjs';

const sourceDigest = 'a'.repeat(64);
const clockDigest = 'b'.repeat(64);

function rgba(timestampMs, fn, width = 48, height = 36) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    const [r, g, b] = fn(x, y);
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
  }
  return { width, height, timestampMs, data };
}

function checker(timestampMs, shift = 0) {
  return rgba(timestampMs, (x, y) => {
    const on = ((Math.floor((x - shift) / 6) + Math.floor(y / 6)) % 2) === 0;
    const v = on ? 230 : 20;
    return [v, v, v];
  });
}

function black(timestampMs) {
  return rgba(timestampMs, () => [0, 0, 0]);
}

function createFixtureDecoder() {
  const calls = [];
  const capabilities = createVideoAdapterCapabilities({
    adapterId: 'decoder/test-fixture',
    decoder: 'fixture-decoder', decoderVersion: '1',
    canDecodeVideo: true, maxFps: 12,
    supportsKeyframeExtract: true, sandboxing: 'declared'
  });
  return {
    calls,
    capabilities,
    async decode(options) {
      calls.push(options);
      const sourceFrames = options.startMs == null
        ? [checker(0), checker(100, 1), black(200)]
        : [checker(options.startMs + 10), checker(options.startMs + 80, 1)];
      const manifest = createVideoFrameManifest({
        sourceDigest, decoder: 'fixture-decoder', decoderVersion: '1',
        frames: sourceFrames.map((frame, frameIndex) => ({
          frameIndex, ptsMs: frame.timestampMs, data: frame.data
        }))
      });
      return {
        capabilities,
        manifest,
        frames: sourceFrames.map((frame, frameIndex) => ({
          frameIndex, ptsMs: frame.timestampMs,
          sha256: manifest.frames[frameIndex].sha256,
          byteLength: frame.data.byteLength,
          width: frame.width, height: frame.height, data: frame.data
        }))
      };
    }
  };
}

test('two-stage pipeline performs sparse overview then bounded anomaly bursts and ledgers manifests', async () => {
  const decoder = createFixtureDecoder();
  const journal = new RunJournal({ runId: 'two-stage-run', store: memoryJournalStore() });
  const ledger = createEvidenceLedger({ journal });
  const result = await runTwoStageVideoAnalysis({
    decoder, sourcePath: '/fixture/clip.mp4', sourceDigest,
    overview: { fps: 2, maxFrames: 8, width: 48, height: 36, durationMs: 1000 },
    burst: { framesPerSecond: 10, maxBurstWindows: 2, maxFramesPerWindow: 8 },
    ledger, runId: 'two-stage-run', projectId: 'game-1',
    environmentDigest: clockDigest
  });
  assert.equal(result.status, 'decoded_and_analyzed');
  assert.equal(result.execution.modelCalls, 0);
  assert.equal(result.execution.sourceDecodePasses, 1 + result.bursts.length);
  assert.equal(decoder.calls[0].fps, 2);
  assert.ok(decoder.calls.slice(1).every(call => call.fps === 10));
  assert.ok(result.burstPlan.windows.length >= 1);
  assert.equal(result.ledgerEntries.length, 1 + result.bursts.filter(item => item.analysis).length);
  const verified = await verifyEvidenceJournal(journal);
  assert.equal(verified.integrity, 'verified');
  assert.equal(verified.entriesChecked, result.ledgerEntries.length);
  const entries = journal.entries;
  assert.ok(entries.every(entry => entry.references.some(ref => ref.kind === 'video-frame-manifest')));
});

test('two-stage pipeline rejects invalid manifests and never trusts a requested PTS as decoded evidence', async () => {
  const decoder = createFixtureDecoder();
  decoder.decode = async options => {
    const result = await createFixtureDecoder().decode(options);
    return { ...result, manifest: { ...result.manifest, manifestSha256: '0'.repeat(64) } };
  };
  await assert.rejects(runTwoStageVideoAnalysis({
    decoder, sourcePath: '/fixture/clip.mp4', sourceDigest
  }), /VIDEO_PIPELINE_DECODE_RESULT_INVALID/);
});

test('two-stage pipeline rejects excessive burst budgets before launching burst decodes', async () => {
  const decoder = createFixtureDecoder();
  await assert.rejects(runTwoStageVideoAnalysis({
    decoder, sourcePath: '/fixture/clip.mp4', sourceDigest,
    burst: { maxBurstWindows: 13 }
  }), /VIDEO_PIPELINE_BURST_BUDGET_INVALID/);
  assert.equal(decoder.calls.length, 1);
});
