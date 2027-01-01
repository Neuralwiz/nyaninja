import test from 'node:test';
import assert from 'node:assert/strict';
import { createCapacityReader } from '../src/runner/computer-capacity-read.mjs';

const now = () => 100000;
const sample = { observedAtMs: now(), cpuSlots: 2, activeCpuProcesses: 0,
  availableMemoryBytes: 123, diskFreeBytes: 10, diskTotalBytes: 12, runnerSlots: 2, activeRunnerJobs: 1 };
const result = raw => ({ output: async () => ({
  exitCode: 0, stdout: new TextEncoder().encode(JSON.stringify(raw))
}) });

test('Cold or missing Linux never starts or runs a probe', async () => {
  const read = createCapacityReader(() => ({ running: false, exec: assert.fail }), now);
  assert.deepEqual(await read(), { status: 'stopped', observedAtMs: now() });
  await assert.rejects(createCapacityReader(() => null, now)(), /UNAVAILABLE/);
});

test('Concurrent reads share a fixed measurement, filter identifiers and never reuse stale samples', async () => {
  let count = 0;
  const container = { running: true, exec: async (argv, options) => {
    count++;
    assert.deepEqual(argv.slice(0, 7), ['/usr/bin/timeout', '--kill-after=1', '4', 'python3', '-I', '-S', '-c']);
    assert.equal(options.cwd, '/workspace');
    return result({ ...sample, runtimeId: 'private', jobs: ['private'] });
  } };
  const read = createCapacityReader(() => container, now);
  const measurements = await Promise.all(Array.from({ length: 32 }, () => read()));
  assert.equal(count, 1);
  for (const item of measurements) assert.deepEqual(item, { status: 'running', ...sample });
  await read();
  assert.equal(count, 2);
});

test('Bad, stale, future, inconsistent and interrupted probes never produce capacity', async () => {
  const container = { running: true };
  const read = createCapacityReader(() => container, now);
  for (const invalid of [{ cpuSlots: 0 }, { diskFreeBytes: 13 }, { runnerSlots: -1 },
    { observedAtMs: 0 }, { observedAtMs: now() + 2000 }, { activeRunnerJobs: '0' }]) {
    container.exec = async () => result({ ...sample, ...invalid });
    await assert.rejects(read(), /INVALID/);
  }
  container.exec = async () => { container.running = false; return result(sample); };
  await assert.rejects(read(), /INVALID/);
});

test('Replacing a running container isolates pending probes and rejects old evidence', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const old = { running: true, exec: async () => { await gate; return result(sample); } };
  let calls = 0;
  const replacement = { running: true, exec: async () => { calls++; return result({ ...sample, cpuSlots: 8 }); } };
  let current = old;
  const read = createCapacityReader(() => current, now);
  const stale = assert.rejects(read(), /INVALID/);
  current = replacement;
  try {
    const fresh = await Promise.all([read(), read()]);
    assert.equal(calls, 1);
    assert.equal(fresh[0].cpuSlots, 8);
    assert.equal(fresh[1].cpuSlots, 8);
  } finally { release(); }
  await stale;
});
