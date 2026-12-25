import test from 'node:test';
import assert from 'node:assert/strict';
import { runReliabilityLaboratory } from '../src/core/reliability-laboratory.mjs';

test('reliability laboratory holds invariants across the minimal fault-injection suite', async () => {
  const report = await runReliabilityLaboratory();
  assert.equal(report.schema, 'nyaninja/reliability-laboratory/v1');
  assert.equal(report.liveCloudflare, 'not_run');
  assert.equal(report.liveWorkerRestart, 'not_run');
  assert.equal(report.paidModel, 'not_run');
  const failed = report.scenarios.filter(row => row.status !== 'passed');
  assert.deepEqual(failed.map(row => ({ id: row.id, reasons: row.reasons })), []);
  assert.equal(report.status, 'passed');
  assert.equal(report.scenarios.length, 30);
});
