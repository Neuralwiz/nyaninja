import test from 'node:test';
import assert from 'node:assert/strict';
import { minimizeCounterexample } from '../src/reality/counterexample-minimizer.mjs';

const reproduces = actions => actions.filter(action => action === 'ignite').length >= 3;

test('delta debugging removes irrelevant actions and returns a one-minimal counterexample', () => {
  const actions = ['wait', 'ignite', 'move', 'ignite', 'wait', 'strike', 'ignite', 'wait'];
  const result = minimizeCounterexample({ actions, reproduces });
  assert.equal(result.status, 'minimized');
  assert.equal(result.minimality, 'one_minimal');
  assert.deepEqual(result.actions, ['ignite', 'ignite', 'ignite']);
  assert.equal(result.minimizedActionCount, 3);
  for (let i = 0; i < result.actions.length; i++) {
    assert.equal(reproduces(result.actions.filter((_, index) => index !== i)), false);
  }
});

test('non-reproducing input is never labelled minimized', () => {
  const result = minimizeCounterexample({ actions: ['wait', 'strike'], reproduces });
  assert.equal(result.status, 'not_reproduced');
  assert.equal(result.minimality, 'not_established');
});

test('budget exhaustion does not claim minimality', () => {
  const result = minimizeCounterexample({ actions: ['a', 'b', 'c', 'd'], reproduces: actions => actions.length > 0, maxEvaluations: 1 });
  assert.equal(result.status, 'budget_exhausted');
  assert.equal(result.minimality, 'not_established');
});

test('predicate errors fail closed', () => {
  const result = minimizeCounterexample({ actions: ['a'], reproduces: () => { throw new Error('fixture unavailable'); } });
  assert.equal(result.status, 'evaluator_error');
  assert.equal(result.minimality, 'not_established');
});

test('invalid budgets and action payloads are rejected', () => {
  assert.throws(() => minimizeCounterexample({ actions: [], reproduces: () => true, maxEvaluations: 0 }), /COUNTEREXAMPLE_BUDGET_INVALID/);
  assert.throws(() => minimizeCounterexample({ actions: {}, reproduces: () => true }), /COUNTEREXAMPLE_ACTIONS_INVALID/);
});
