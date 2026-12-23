import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAdaptiveExperiment, assertAdaptiveExperimentFence, appendAdaptiveExperimentProposal } from '../src/core/adaptive-experiment-contract.mjs';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';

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
  const oversized = plan();
  oversized.steps[0].input.note = 'x'.repeat(5000);
  assert.throws(() => validateAdaptiveExperiment(oversized, {
    expectedFence: fence, allowedCapabilities: ['browser.snapshot', 'browser.navigate']
  }), /ADAPTIVE_EXPERIMENT_PAYLOAD_BOUNDS/);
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


test('appends a fenced Product Genome-bound proposal to the existing Mission journal', async () => {
  const productGenomeDigest = 'b'.repeat(64);
  const candidate = plan();
  candidate.productGenomeDigest = productGenomeDigest;
  const boundFence = { ...fence, productGenomeDigest };
  const validated = validateAdaptiveExperiment(candidate, {
    expectedFence: boundFence, allowedCapabilities: ['browser.snapshot', 'browser.navigate'], now: 123
  });
  const journal = new RunJournal({
    runId: fence.runId, missionId: fence.missionId, attemptId: fence.attemptId,
    store: memoryJournalStore()
  });
  const receipt = await appendAdaptiveExperimentProposal(journal, validated, boundFence);
  assert.equal(receipt.name, 'adaptive_experiment.proposed');
  assert.equal(receipt.status, 'not_run');
  assert.equal(receipt.input.contractDigest, validated.digest);
  assert.equal(receipt.input.productGenomeDigest, productGenomeDigest);
  assert.equal(await journal.verify(), true);
  assert.equal(journal.entries.length, 1);
});

test('refuses to append a proposal to a different run journal', async () => {
  const validated = validateAdaptiveExperiment(plan(), {
    expectedFence: fence, allowedCapabilities: ['browser.snapshot', 'browser.navigate'], now: 123
  });
  const journal = new RunJournal({
    runId: 'other-run', missionId: fence.missionId, attemptId: fence.attemptId,
    store: memoryJournalStore()
  });
  await assert.rejects(() => appendAdaptiveExperimentProposal(journal, validated, fence),
    /ADAPTIVE_EXPERIMENT_JOURNAL_FENCE_MISMATCH/);
  assert.equal(journal.entries.length, 0);
});

test('rejects unrecognized top-level contract fields instead of silently ignoring them', () => {
  const candidate = plan();
  candidate.executorOverride = 'untrusted';
  assert.throws(() => validateAdaptiveExperiment(candidate, {
    expectedFence: fence, allowedCapabilities: ['browser.snapshot', 'browser.navigate']
  }), /ADAPTIVE_EXPERIMENT_FIELDS_INVALID/);
});


test('rejects target origins containing credentials, paths, or unsupported schemes', () => {
  for (const origin of ['https://user:pass@example.test', 'https://example.test/private', 'javascript:alert(1)']) {
    const candidate = plan();
    candidate.target.origin = origin;
    assert.throws(() => validateAdaptiveExperiment(candidate, {
      expectedFence: fence, allowedCapabilities: ['browser.snapshot', 'browser.navigate']
    }), /ADAPTIVE_EXPERIMENT_TARGET_ORIGIN_INVALID/);
  }
});


test('binds an adaptive experiment to the exact Product Genome digest when supplied', () => {
  const productGenomeDigest = 'b'.repeat(64);
  const candidate = plan();
  candidate.productGenomeDigest = productGenomeDigest;
  const boundFence = { ...fence, productGenomeDigest };
  const validated = validateAdaptiveExperiment(candidate, {
    expectedFence: boundFence,
    allowedCapabilities: ['browser.snapshot', 'browser.navigate'],
    now: 123
  });
  assert.equal(assertAdaptiveExperimentFence(validated, boundFence), true);
  assert.throws(() => validateAdaptiveExperiment(candidate, {
    expectedFence: { ...boundFence, productGenomeDigest: 'c'.repeat(64) },
    allowedCapabilities: ['browser.snapshot', 'browser.navigate']
  }), /ADAPTIVE_EXPERIMENT_PRODUCT_GENOME_MISMATCH/);
  assert.throws(() => assertAdaptiveExperimentFence(validated, {
    ...boundFence, productGenomeDigest: 'c'.repeat(64)
  }), /ADAPTIVE_EXPERIMENT_FENCE_STALE/);
});


test('rejects unsafe object keys and duplicate observation identifiers', () => {
  const unsafe = plan();
  Object.defineProperty(unsafe.steps[0].input, '__proto__', { value: { polluted: true }, enumerable: true });
  assert.throws(() => validateAdaptiveExperiment(unsafe, {
    expectedFence: fence, allowedCapabilities: ['browser.snapshot', 'browser.navigate']
  }), /ADAPTIVE_EXPERIMENT_UNSAFE_PROPERTY/);
  const duplicate = plan();
  duplicate.observations.push({ id: 'route-loaded', question: 'A second ambiguous observation?' });
  assert.throws(() => validateAdaptiveExperiment(duplicate, {
    expectedFence: fence, allowedCapabilities: ['browser.snapshot', 'browser.navigate']
  }), /ADAPTIVE_EXPERIMENT_OBSERVATIONS_INVALID/);
});

test('rejects invalid trusted contract limits rather than silently disabling bounds', () => {
  assert.throws(() => validateAdaptiveExperiment(plan(), {
    expectedFence: fence, allowedCapabilities: ['browser.snapshot', 'browser.navigate'], maxSteps: 'unbounded'
  }), /ADAPTIVE_EXPERIMENT_LIMITS_INVALID/);
});


test('rejects model-authored shell and command payloads from experiment steps', () => {
  for (const key of ['command', 'shell', 'argv', 'runCommand']) {
    const candidate = plan();
    candidate.steps[0].input[key] = 'npm test';
    assert.throws(() => validateAdaptiveExperiment(candidate, {
      expectedFence: fence, allowedCapabilities: ['browser.snapshot', 'browser.navigate']
    }), /ADAPTIVE_EXPERIMENT_EXECUTABLE_PAYLOAD_FORBIDDEN/);
  }
});

 test('validated experiment is deeply immutable and detached from model input', () => {
  const input = plan();
  const validated = validateAdaptiveExperiment(input, {
    expectedFence: fence, allowedCapabilities: ['browser.snapshot', 'browser.navigate'], now: 123
  });
  input.steps[0].input.maxNodes = 1;
  assert.equal(validated.steps[0].input.maxNodes, 80);
  assert.throws(() => { validated.steps[0].input.maxNodes = 1; }, TypeError);
  assert.throws(() => { validated.budget.maxSteps = 99; }, TypeError);
  assert.throws(() => { validated.fence.generation = 99; }, TypeError);
  assert.throws(() => { validated.steps.push({}); }, TypeError);
  assert.throws(() => { validated.observations[0].question = 'changed'; }, TypeError);
  assert.equal(assertAdaptiveExperimentFence(validated, fence), true);
});
