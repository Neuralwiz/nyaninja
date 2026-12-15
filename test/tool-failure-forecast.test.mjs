import test from 'node:test';
import assert from 'node:assert/strict';
import { forecastToolFailures, verifyToolFailureForecast, formatToolFailureForecast } from '../src/core/tool-failure-forecast.mjs';

const tools = [
  { name: 'reader_tool', version: '1.0.0', risk: 'read', availability: true, effects: ['workspace.read'] },
  { name: 'writer_tool', version: '1.0.0', risk: 'write', availability: true, effects: ['workspace.write'] },
  { name: 'asset_deleter', version: '1.0.0', risk: 'write', availability: true, effects: ['project.asset.delete', 'workspace.write'] },
  { name: 'remote_tool', version: '1.0.0', risk: 'external', availability: true, effects: ['network.write'] }
];

test('forecasts repeated failures and elevates destructive external tools', () => {
  const receipts = [
    ...Array.from({ length: 4 }, () => ({ kind: 'tool', name: 'asset_deleter', status: 'failed' })),
    { kind: 'tool', name: 'remote_tool', status: 'unknown' },
    { kind: 'tool', name: 'remote_tool', status: 'unknown' }
  ];
  const state = forecastToolFailures({ tools, receipts });
  assert.equal(verifyToolFailureForecast(state), true);
  assert.equal(state.forecasts.find(item => item.toolName === 'asset_deleter').level, 'critical');
  assert.ok(state.forecasts.find(item => item.toolName === 'remote_tool').score >= 50);
  assert.equal(state.boundary.executionBlocked, false);
  assert.match(formatToolFailureForecast(state), /Scores are not probabilities/);
});

test('policy blocks and owner cancellations are not misclassified as tool failures', () => {
  const state = forecastToolFailures({
    tools, receipts: [
      { kind: 'tool', name: 'reader_tool', status: 'blocked', output: { reason: 'TOOL_POLICY_DENIED' } },
      { kind: 'tool', name: 'reader_tool', status: 'cancelled' }
    ]
  });
  const reader = state.forecasts.find(item => item.toolName === 'reader_tool');
  assert.equal(reader.observations.failures, 0);
  assert.equal(reader.observations.policyBlocked, 1);
  assert.equal(reader.observations.cancelled, 1);
});

test('accepts long Mission journals while keeping its analysis window bounded', () => {
  const receipts = Array.from({ length: 12000 }, (_, index) => ({
    kind: 'tool', name: 'reader_tool', status: index === 11999 ? 'failed' : 'ok'
  }));
  const state = forecastToolFailures({ tools, receipts });
  assert.equal(state.coverage.receiptWindow, 80);
  assert.equal(state.forecasts.find(item => item.toolName === 'reader_tool').observations.sampleSize, 8);
});

test('unknown outcomes raise uncertainty but are not counted as failures', () => {
  const state = forecastToolFailures({
    tools, receipts: [{ kind: 'tool', name: 'reader_tool', status: 'unknown' }]
  });
  const reader = state.forecasts.find(item => item.toolName === 'reader_tool');
  assert.equal(reader.observations.unknown, 1);
  assert.equal(reader.observations.failures, 0);
});

test('detects shared mutating effects as coupling, not causal dependencies', () => {
  const state = forecastToolFailures({
    tools, receipts: [{ kind: 'tool', name: 'asset_deleter', status: 'failed' }]
  });
  const group = state.coupling.find(item => item.effect === 'workspace.write');
  assert.equal(group.relation, 'shared_effect_coupling_not_proven_dependency');
  assert.ok(group.toolNames.includes('writer_tool'));
});

test('forecasts timeout-budget conflicts and ambiguous per-call side effects', () => {
  const state = forecastToolFailures({
    remainingMs: 500,
    tools: [
      { name: 'slow_tool', version: '1.0.0', risk: 'read', availability: true,
        effects: [], timeoutMs: 5000, idempotency: 'required' },
      { name: 'side_effect_tool', version: '1.0.0', risk: 'external', availability: true,
        effects: ['network.write'], timeoutMs: 1000, idempotency: 'per_call', reconciliationAvailable: false }
    ],
    receipts: [
      { kind: 'tool', name: 'slow_tool', status: 'ok' },
      { kind: 'tool', name: 'side_effect_tool', status: 'unknown' }
    ]
  });
  const slow = state.forecasts.find(item => item.toolName === 'slow_tool');
  const sideEffect = state.forecasts.find(item => item.toolName === 'side_effect_tool');
  assert.equal(slow.riskContext.budgetConflict, true);
  assert.equal(slow.forecast, 'tool_timeout_may_exceed_remaining_run_budget');
  assert.equal(sideEffect.riskContext.ambiguousRetryRisk, true);
  assert.equal(sideEffect.forecast, 'unknown_outcome_may_repeat_non_idempotent_side_effect');
});

test('reports unavailable or truncated registry metadata instead of implying full coverage', () => {
  const state = forecastToolFailures({ tools: tools.slice(0, 2), registryMetadataAvailable: false, registryTruncated: true });
  assert.equal(state.coverage.registryMetadataAvailable, false);
  assert.equal(state.coverage.registryTruncated, true);
});

test('unobserved tools are not labelled safe', () => {
  const state = forecastToolFailures({ tools, receipts: [] });
  assert.equal(state.coverage.unobservedToolCount, tools.length);
  assert.equal(state.forecasts.length, 0);
  assert.equal(state.interpretation.absenceOfHistoryDoesNotMeanSafe, true);
});

test('rejects tampered digests and excessive or invalid metadata', () => {
  const state = forecastToolFailures({ tools, receipts: [] });
  assert.equal(verifyToolFailureForecast({ ...state, coverage: { ...state.coverage, unobservedToolCount: 0 } }), false);
  assert.throws(() => forecastToolFailures({ tools: [...tools, ...tools], receipts: [] }), /INVALID|DUPLICATE/);
});
