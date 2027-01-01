import test from 'node:test';
import assert from 'node:assert/strict';
import { laboratoryReplay, batchMeasurements } from '../src/core/laboratory-replay.mjs';

function batch() {
  return {
    kind: 'tool', name: 'terminal_batch', status: 'ok',
    output: {
      schema: 'nyaninja/terminal-batch-result/v1', workspaceRevision: 0, status: 'partial',
      commands: [
        { success: true, stdout: 'private-output', outputTruncated: true },
        { success: false, timedOut: true, command: 'private-command' }
      ],
      telemetry: { wallTimeMs: 25, peakConcurrency: 2, configuredParallelism: 4,
        totalCommandDurationMs: 40, timedOutCount: 1, truncatedOutputCount: 1, extra: 'private-data' }
    }
  };
}

test('Batch measurements retain partial failures without copying commands or output', () => {
  const entry = batch();
  entry.output.telemetry = batchMeasurements(entry.output);
  assert.deepEqual(laboratoryReplay(entry), {
    source: 'recorded_batch', workspaceRevision: 0, commandCount: 2, failedCount: 1,
    wallTimeMs: 25, peakConcurrency: 2, configuredParallelism: 4,
    totalCommandDurationMs: 40, timedOutCount: 1, truncatedOutputCount: 1
  });
});

test('Missing, inconsistent and unrelated measurements never become evidence', () => {
  for (const change of [
    e => { e.kind = 'model'; }, e => { e.status = 'failed'; },
    e => { e.output.status = 'completed'; }, e => { delete e.output.telemetry; },
    e => { e.output.workspaceRevision = null; }, e => { e.output.telemetry.wallTimeMs = -1; },
    e => { e.output.telemetry.peakConcurrency = 3; }, e => { e.output.telemetry.timedOutCount = 0; },
    e => { e.output.telemetry.totalCommandDurationMs = Infinity; }
  ]) {
    const entry = batch();
    change(entry);
    assert.equal(laboratoryReplay(entry), null);
  }
});
