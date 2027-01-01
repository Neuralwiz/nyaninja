import test from 'node:test';
import assert from 'node:assert/strict';
import { executeReadOnlyTerminalBatch } from '../src/runner/terminal-batch-executor.mjs';

function command(id) {
  return {
    id,
    command: 'pwd',
    executable: 'pwd',
    argv: [],
    cwd: '/workspace',
    timeoutSeconds: 5
  };
}

function fixture(exitCodes = [0]) {
  let index = 0;
  return {
    container: {
      async exec() {
        const exitCode = exitCodes[index++];
        return {
          stdout: {},
          stderr: {},
          exitCode: Promise.resolve(exitCode),
          kill() {}
        };
      }
    },
    readHeadTail: async () => ({ truncated: false }),
    terminalText: () => '',
    maxOutputBytes: 4096
  };
}

test('Laboratory batch exposes bounded execution telemetry', async () => {
  const result = await executeReadOnlyTerminalBatch({
    ...fixture([0, 0, 0]),
    commands: ['a', 'b', 'c'].map(command),
    maxParallelism: 2
  });

  assert.equal(result.status, 'completed');
  assert.equal(result.telemetry.configuredParallelism, 2);
  assert.equal(result.telemetry.peakConcurrency, 2);
  assert.equal(result.telemetry.timedOutCount, 0);
  assert.ok(result.telemetry.wallTimeMs >= 0);
  assert.ok(result.commands.every(c =>
    Number.isSafeInteger(c.durationMs) && c.durationMs >= 0
  ));
  assert.equal(
    result.telemetry.totalCommandDurationMs,
    result.commands.reduce((sum, c) => sum + c.durationMs, 0)
  );
});

test('Laboratory telemetry distinguishes timeouts from other failures', async () => {
  const result = await executeReadOnlyTerminalBatch({
    ...fixture([0, 124, 1]),
    commands: ['a', 'b', 'c'].map(command),
    maxParallelism: 1
  });

  assert.equal(result.status, 'partial');
  assert.equal(result.failedCount, 2);
  assert.equal(result.telemetry.timedOutCount, 1);
  assert.equal(result.telemetry.peakConcurrency, 1);
});

test('Empty Laboratory batch reports zero active work', async () => {
  const result = await executeReadOnlyTerminalBatch({
    ...fixture(),
    commands: []
  });

  assert.equal(result.telemetry.peakConcurrency, 0);
  assert.equal(result.telemetry.totalCommandDurationMs, 0);
  assert.equal(result.commandCount, 0);
});
