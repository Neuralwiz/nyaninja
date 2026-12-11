import test from 'node:test';
import assert from 'node:assert/strict';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';
import { createPatternEngine } from '../src/patterns/pattern-engine.mjs';
import { createSubNinjaBridge } from '../src/patterns/subninja-bridge.mjs';
import { createSubNinjaSpecialists, runSubNinjaReview } from '../src/core/subninja-review.mjs';

const makeEngine = runId => {
  const journal = new RunJournal({ runId, store: memoryJournalStore() });
  return { journal, engine: createPatternEngine({ journal }) };
};

test('SubNinja model specialists run independently in parallel and return bounded structured findings', async () => {
  let active = 0, maximum = 0;
  const model = {
    complete: async ({ messages, tools, signal }) => {
      assert.deepEqual(tools, []);
      assert.ok(signal);
      active++; maximum = Math.max(maximum, active);
      await new Promise(resolve => setTimeout(resolve, 15));
      active--;
      const prompt = messages[0].content;
      return { kind: 'final', text: JSON.stringify({
        summary: prompt.includes('skeptic') ? 'Assumptions challenged' : 'Review complete',
        counterexamples: prompt.includes('skeptic') ? ['missing failure evidence'] : [],
        weaknesses: [], alternatives: []
      }) };
    }
  };
  const { journal, engine } = makeEngine('subninja-model');
  const bridge = createSubNinjaBridge({ patternEngine: engine, specialists: createSubNinjaSpecialists({ model }) });
  const review = await runSubNinjaReview({
    patternEngine: engine, subNinja: bridge, runId: 'subninja-model',
    goal: 'Review the proposed parallel execution design',
    context: { plan: { tasks: ['inspect', 'test'] }, apiKey: 'never persist this', note: 'no secrets' },
    signal: new AbortController().signal
  });
  assert.equal(review.status, 'completed');
  assert.equal(maximum, 3);
  assert.deepEqual(review.selectedSpecialists, ['skeptic', 'architect', 'failure-hunter']);
  assert.deepEqual(review.results[0].findings.counterexamples, ['missing failure evidence']);
  assert.equal(engine.listObservations()[0].payloadDigest.length, 64);
  assert.equal(JSON.stringify(journal.entries).includes('never persist this'), false);
  assert.equal(await journal.verify(), true);
});

test('SubNinja specialist errors remain partial and never become a pass', async () => {
  const { engine } = makeEngine('subninja-partial');
  const bridge = createSubNinjaBridge({
    patternEngine: engine,
    specialists: [
      { id: 'available', challenge: async () => ({ summary: 'reviewed' }) },
      { id: 'offline', challenge: async () => { throw new Error('SPECIALIST_OFFLINE'); } }
    ]
  });
  const review = await runSubNinjaReview({
    patternEngine: engine, subNinja: bridge, runId: 'subninja-partial',
    goal: 'Review a plan', context: { source: 'current plan' }
  });
  assert.equal(review.status, 'partial');
  assert.equal(review.results.find(item => item.specialist === 'offline').status, 'failed');
  assert.equal(review.results.find(item => item.specialist === 'available').status, 'completed');
});

test('SubNinja review redacts secrets in the review goal before persisting its Pattern Engine record', async () => {
  const { journal, engine } = makeEngine('subninja-goal-redaction');
  const bridge = createSubNinjaBridge({
    patternEngine: engine,
    specialists: [{ id: 'observer', challenge: async () => ({ summary: 'checked' }) }]
  });
  await runSubNinjaReview({
    patternEngine: engine, subNinja: bridge, runId: 'subninja-goal-redaction',
    goal: 'Review the configuration token=do-not-store-this-value',
    context: { scope: 'safe' }
  });
  assert.equal(JSON.stringify(journal.entries).includes('do-not-store-this-value'), false);
  assert.equal(engine.listObservations()[0].statement.includes('do-not-store-this-value'), false);
});

test('SubNinja review rejects oversized contexts and redacts sensitive fields before delegation', async () => {
  const { engine } = makeEngine('subninja-redact');
  let received;
  const bridge = createSubNinjaBridge({
    patternEngine: engine,
    specialists: [{ id: 'observer', challenge: async ({ context }) => { received = context; return { summary: 'checked' }; } }]
  });
  await runSubNinjaReview({
    patternEngine: engine, subNinja: bridge, runId: 'subninja-redact',
    goal: 'Review a safe context', context: { apiKey: 'secret-value', nested: { token: 'secret-token', status: 'ok' } }
  });
  assert.equal(received.apiKey, '[redacted]');
  assert.equal(received.nested.token, '[redacted]');
  await assert.rejects(runSubNinjaReview({
    patternEngine: engine, subNinja: bridge, runId: 'subninja-redact',
    goal: 'Oversized context', context: { data: Array.from({ length: 10 }, () => 'x'.repeat(2000)) }
  }), /SUBNINJA_REVIEW_CONTEXT_TOO_LARGE/);
});
