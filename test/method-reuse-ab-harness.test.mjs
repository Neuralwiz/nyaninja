import test from 'node:test';
import assert from 'node:assert/strict';
import { compareAcceptanceArms, extractAcceptanceTelemetry } from '../scripts/run-method-reuse-ab-harness.mjs';

test('deterministic acceptance telemetry reports zero model calls as zero', () => {
  const telemetry = extractAcceptanceTelemetry({
    durationMs: 1200,
    runCostUsd: 0,
    geometricQuality: 'passed',
    requirementsMet: 'partial',
    telemetryCapture: 'complete',
    receipts: [
      { kind: 'tool', name: 'project_build', status: 'ok' },
      { kind: 'tool', name: 'project_build', status: 'failed' }
    ]
  });
  assert.equal(telemetry.modelCalls, 0);
  assert.equal(telemetry.costUsd, 0);
  assert.equal(telemetry.failedAttempts, 1);
  assert.equal(telemetry.toolCount, 2);
  assert.equal(telemetry.computeWork, 'not_run');
  assert.equal(telemetry.cpuTimeMs, 'not_run');
  assert.equal(telemetry.memoryBytes, 'not_run');
  assert.equal(telemetry.computeCostUsd, 'not_run');
  assert.equal(telemetry.productionTimeMs, 1200);
});

test('missing or truncated acceptance telemetry stays not_run', () => {
  for (const run of [{}, { receipts: [] }, { receipts: [{ kind: 'tool', status: 'ok' }] }, { telemetryCapture: 'truncated', receipts: [] }]) {
    const telemetry = extractAcceptanceTelemetry(run);
    assert.equal(telemetry.modelCalls, 'not_run');
    assert.equal(telemetry.failedAttempts, 'not_run');
    assert.equal(telemetry.toolCount, 'not_run');
    assert.equal(telemetry.computeWork, 'not_run');
  }
  const report = compareAcceptanceArms({});
  assert.equal(report.modelCallsReportedAsZero, false);
  assert.equal(report.measuredBenefit.modelCalls, 'not_run');
  assert.equal(report.measuredBenefit.failedAttempts, 'not_run');
  assert.equal(report.measuredBenefit.toolCount, 'not_run');
});

test('A/B harness compares reuse arms from existing telemetry without inventing model calls', () => {
  const report = compareAcceptanceArms({
    withoutReuse: {
      durationMs: 2000, runCostUsd: 0, methodReuse: false, telemetryCapture: 'complete',
      receipts: [{ kind: 'tool', status: 'failed' }, { kind: 'tool', status: 'ok' }]
    },
    withReuse: {
      durationMs: 1500, runCostUsd: 0, methodReuse: true, telemetryCapture: 'complete',
      receipts: [{ kind: 'tool', status: 'ok' }]
    }
  });
  assert.equal(report.modelCallsReportedAsZero, true);
  assert.equal(report.withoutReuse.modelCalls, 0);
  assert.equal(report.withReuse.modelCalls, 0);
  assert.equal(report.measuredBenefit.failedAttempts, -1);
  assert.equal(report.measuredBenefit.toolCount, -1);
  assert.equal(report.measuredBenefit.computeWork, 'not_run');
  assert.equal(report.withReuse.methodReuse, true);
});
