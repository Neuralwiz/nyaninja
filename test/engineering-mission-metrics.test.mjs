import test from 'node:test';
import assert from 'node:assert/strict';
import { projectEngineeringMissionMetrics } from '../src/core/engineering-mission-metrics.mjs';

test('engineering mission metrics count tools, repeats, recovery and never invent verification', () => {
  const metrics = projectEngineeringMissionMetrics({
    status: 'completed_with_caveat',
    startedAt: '2026-12-21T10:00:00.000Z',
    endedAt: '2026-12-21T10:02:30.000Z',
    costUsd: 0.42,
    receipts: [
      { kind: 'tool', name: 'terminal_exec', status: 'failed', input: { command: 'npm test' } },
      { kind: 'tool', name: 'terminal_exec', status: 'failed', input: { command: 'npm test' } },
      { kind: 'tool', name: 'workspace_read_file', status: 'ok', input: { path: 'src/a.mjs' } },
      { kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'npm test -- --grep health' } }
    ],
    events: [
      { type: 'mission.agent_run_resumed' },
      { type: 'agent.stall_detected' }
    ]
  });

  assert.equal(metrics.schema, 'nyaninja/engineering-mission-metrics/v1');
  assert.equal(metrics.authority, 'observation_only');
  assert.equal(metrics.success, false);
  assert.equal(metrics.partialSuccess, true);
  assert.equal(metrics.durationMs, 150_000);
  assert.equal(metrics.costUsd, 0.42);
  assert.equal(metrics.toolCalls, 4);
  assert.equal(metrics.failedTools, 2);
  assert.equal(metrics.okTools, 2);
  assert.equal(metrics.repeatedIdenticalCalls, 1);
  assert.equal(metrics.repeatedIdenticalFailures, 1);
  assert.equal(metrics.resumeCount, 1);
  assert.equal(metrics.stallCount, 1);
  assert.equal(metrics.verification.independent, 'not_run');
});

test('missing evidence stays zeroed and verification stays not_run', () => {
  const metrics = projectEngineeringMissionMetrics({});
  assert.equal(metrics.toolCalls, 0);
  assert.equal(metrics.durationMs, null);
  assert.equal(metrics.costUsd, null);
  assert.equal(metrics.status, null);
  assert.equal(metrics.verification.independent, 'not_run');
});

test('bound independent verification is reported without inventing a pass', () => {
  const passed = projectEngineeringMissionMetrics({
    status: 'completed', independentVerification: 'passed'
  });
  assert.equal(passed.verification.independent, 'passed');
  const invented = projectEngineeringMissionMetrics({
    status: 'completed', independentVerification: 'verified'
  });
  assert.equal(invented.verification.independent, 'not_run');
});

test('only tool receipts count as tool calls and unverified completion is not success', () => {
  const metrics = projectEngineeringMissionMetrics({
    status: 'completed', independentVerification: 'not_run',
    receipts: [
      { kind: 'model', name: 'complete', status: 'ok' },
      { kind: 'mission', name: 'finish_guard', status: 'ok' },
      { kind: 'tool', name: 'workspace_read_file', status: 'ok' }
    ]
  });
  assert.equal(metrics.toolCalls, 1);
  assert.equal(metrics.success, false);
});
