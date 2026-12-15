import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAdaptiveExperiment, assertAdaptiveExperimentFence } from '../src/core/adaptive-experiment-contract.mjs';

const fence = {
  missionId: 'mission-1', runId: 'run-1', attemptId: 'attempt-1',
  generation: 3, planDigest: 'a'.repeat(64)
};
const plan = () => ({
  schema: 'nyaninja/adaptive-experiment/v1',
  fence: { missionId: fence.missionId, runId: fence.runId, attemptId: fence.attemptId, generation: fence.generation },
  planDigest: fence.planDigest,
  target: { kind: 'web-app', id: 'target-1', origin: 'https://example.test' },
  goal: 'Determine whether account navigation is reliable.',
  hypothesis: 'The account route remains available after navigation from the home page.',
  preconditions: ['Owner has authorized read-only inspection.'],
  steps: [
    { id: 'observe-home', capability: 'browser.snapshot', input: { maxNodes: 80 } },
    { id: 'open-account', capability: 'browser.navigate', input: { url: 'https://example.test/account' } }
  ],
  observations: [{ id: 'route-loaded', question: 'Did the account page render its expected primary content?' }],
  falsifiers: ['The route redirects away from the target origin.', 'The page fails to render primary content.'],
  budget: { maxSteps: 2, maxDurationMs: 20000, maxEvidenceBytes: 100000 }
});

test('accepts open-vocabulary experiments when each capability is adapter-authorized', () => {
  const validated = validateAdaptiveExperiment(plan(), {
    expectedFence: fence, allowedCapabilities: ['browser.snapshot', 'browser.navigate'], now: 123
  });
  assert.equal(validated.stepCount, 2);
  assert.match(validated.digest, /^[a-f0-9]{64}$/);
  assert.equal(assertAdaptiveExperimentFence(validated, fence), true);
});

test('rejects capabilities that the trusted adapter did not expose', () => {
  assert.throws(() => validateAdaptiveExperiment(plan(), {
    expectedFence: fence, allowedCapabilities: ['browser.snapshot']
  }), /ADAPTIVE_EXPERIMENT_STEP_INVALID/);
});

test('rejects stale Mission generations and changed plan digests', () => {
  assert.throws(() => validateAdaptiveExperiment(plan(), {
    expectedFence: { ...fence, generation: 2 },
    allowedCapabilities: ['browser.snapshot', 'browser.navigate']
  }), /ADAPTIVE_EXPERIMENT_FENCE_MISMATCH/);
  const validated = validateAdaptiveExperiment(plan(), {
    expectedFence: fence, allowedCapabilities: ['browser.snapshot', 'browser.navigate']
  });
  assert.throws(() => assertAdaptiveExperimentFence(validated, { ...fence, generation: 4 }),
    /ADAPTIVE_EXPERIMENT_FENCE_STALE/);
});

test('rejects secret-bearing model plan fields', () => {
  const candidate = plan();
  candidate.steps[0].input.password = 'never';
  assert.throws(() => validateAdaptiveExperiment(candidate, {
    expectedFence: fence, allowedCapabilities: ['browser.snapshot', 'browser.navigate']
  }), /ADAPTIVE_EXPERIMENT_SECRET_FIELD_FORBIDDEN/);
});

test('rejects executable payload fields and oversized arbitrary payloads', () => {
  const candidate = plan();
  candidate.steps[0].input.script = { nested: { code: 'x'.repeat(5000) } };
  assert.throws(() => validateAdaptiveExperiment(candidate, {
    expectedFence: fence, allowedCapabilities: ['browser.snapshot', 'browser.navigate']
  }), /ADAPTIVE_EXPERIMENT_EXECUTABLE_PAYLOAD_FORBIDDEN/);
});

test('rejects missing falsifiers and budget expansion', () => {
  const candidate = plan();
  candidate.falsifiers = [];
  assert.throws(() => validateAdaptiveExperiment(candidate, {
    expectedFence: fence, allowedCapabilities: ['browser.snapshot', 'browser.navigate']
  }), /ADAPTIVE_EXPERIMENT_FALSIFIERS_REQUIRED/);
  const expanded = plan();
  expanded.budget.maxDurationMs = 999999;
  assert.throws(() => validateAdaptiveExperiment(expanded, {
    expectedFence: fence, allowedCapabilities: ['browser.snapshot', 'browser.navigate']
  }), /ADAPTIVE_EXPERIMENT_BUDGET_INVALID/);
});
