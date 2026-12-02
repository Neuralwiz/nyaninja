import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryJournalStore, RunJournal } from '../src/core/journal.mjs';
import { createPatternEngine } from '../src/patterns/pattern-engine.mjs';
import { createSubNinjaBridge } from '../src/patterns/subninja-bridge.mjs';
import { runAgent } from '../src/core/agent-loop.mjs';

const journal = runId => new RunJournal({ runId, store: memoryJournalStore() });
const cardInput = overrides => ({
  title: 'Evidence-bound repair',
  purpose: 'Repair code without trusting the candidate to verify itself',
  mechanism: 'Use a bounded complete workspace, isolated execution and an independent frozen evaluator',
  invariants: ['candidate cannot edit evaluator', 'missing evidence is not success'],
  preconditions: ['trusted workspace manifest exists'],
  targetEngine: 'repair',
  applicability: ['source-repair'],
  falsificationTest: 'Attempt to modify the evaluator and prove the candidate is rejected',
  blastRadius: 'Candidate workspace only',
  ...overrides
});

test('pattern engine records observations, creates composable patterns and preserves lineage', async () => {
  const runJournal = journal('pattern-lineage');
  const engine = createPatternEngine({ journal: runJournal });
  const observation = await engine.recordObservation({
    domain: 'source-repair', statement: 'A complete source and test snapshot avoids false candidate evaluation',
    source: { kind: 'change_capsule', id: 'capsule-1' }, payload: { result: 'candidate evaluated against bounded snapshot' }
  });
  const first = await engine.createPattern(cardInput({ sourceObservationIds: [observation.id] }));
  const second = await engine.createPattern(cardInput({
    title: 'Independent verification', purpose: 'Keep evaluation independent from candidate changes',
    mechanism: 'Pin evaluator digest and reject mismatched receipts', invariants: ['evaluator digest must match'],
    sourceObservationIds: [observation.id]
  }));
  const composed = await engine.compose(cardInput({
    title: 'Evidence-bound autonomous repair system',
    purpose: 'Compose snapshot integrity and independent verification into one repair architecture',
    mechanism: 'Combine complete workspace manifests with a frozen evaluator and evidence-bound candidate results',
    invariants: ['candidate cannot edit evaluator', 'complete workspace is manifest-bound'],
    parentPatternIds: [first.patternId, second.patternId]
  }));
  assert.equal(composed.state, 'candidate');
  assert.equal(engine.listLineage().filter(x => x.from === composed.patternId).length, 2);
  assert.equal(await runJournal.verify(), true);
});

test('candidate patterns cannot become proven without independent evidence and explicit scope', async () => {
  const engine = createPatternEngine({ journal: journal('pattern-proof') });
  const pattern = await engine.createPattern(cardInput());
  await assert.rejects(engine.recordOutcome({
    patternId: pattern.patternId, outcome: 'proven_in_scope', evidenceRefs: ['receipt-1'],
    verificationStatus: 'passed', independentVerifier: false, scope: 'source-repair', conclusion: 'Looks good'
  }), /PATTERN_PROOF_GATE_FAILED/);
  const outcome = await engine.recordOutcome({
    patternId: pattern.patternId, outcome: 'proven_in_scope', evidenceRefs: ['receipt-1'],
    verificationStatus: 'passed', independentVerifier: true, scope: 'source-repair',
    baselineDigest: 'a'.repeat(64), candidateDigest: 'b'.repeat(64),
    conclusion: 'Passed independent holdout in source-repair scope'
  });
  assert.equal(outcome.outcome, 'proven_in_scope');
  const found = await engine.retrieve({ query: 'independent evaluator repair', domain: 'source-repair' });
  assert.equal(found.length, 1);
  assert.equal(found[0].maturity, 'proven_in_scope');
});

test('falsified and inconclusive outcomes remain in lineage and are not retrieved as proven', async () => {
  const engine = createPatternEngine({ journal: journal('pattern-falsify') });
  const pattern = await engine.createPattern(cardInput());
  await engine.recordOutcome({
    patternId: pattern.patternId, outcome: 'falsified', evidenceRefs: ['counterexample-1'],
    verificationStatus: 'failed', conclusion: 'Counterexample disproved the invariant'
  });
  assert.equal((await engine.retrieve({ query: 'evidence repair', includeCandidates: false })).length, 0);
  assert.equal(engine.listOutcomes(pattern.patternId).length, 1);
});

test('SubNinja specialists challenge patterns through the shared journal without owning state', async () => {
  const runJournal = journal('subninja-challenge');
  const engine = createPatternEngine({ journal: runJournal });
  const pattern = await engine.createPattern(cardInput());
  const bridge = createSubNinjaBridge({
    patternEngine: engine,
    specialists: [
      { id: 'skeptic', challenge: async () => ({ summary: 'Check hidden assumptions', counterexamples: ['stale evaluator'] }) },
      { id: 'architect', challenge: async () => ({ summary: 'Alternative composition', alternatives: ['separate observation from proof'] }) },
      { id: 'failure-hunter', challenge: async () => { throw Object.assign(new Error('offline'), { code: 'SPECIALIST_OFFLINE' }); } }
    ]
  });
  const result = await bridge.challenge({ runId: 'mission-1', patternId: pattern.patternId, context: { project: 'demo' } });
  assert.equal(result.status, 'partial');
  assert.equal(result.results.length, 3);
  assert.equal(engine.listChallenges(pattern.patternId).length, 3);
  assert.equal(await runJournal.verify(), true);
});

test('Operator loop injects relevant patterns as reference data, never as policy', async () => {
  let seen = '';
  const result = await runAgent({
    runId: 'operator-pattern-context', goal: 'Repair source safely',
    model: { complete: async ({ messages }) => {
      seen = messages.map(x => x.content).join('\n');
      return { kind: 'final', text: 'I can proceed with verified evidence.' };
    }},
    registry: { get: () => null, listForModel: () => [] },
    authorizeTool: async () => ({ allowed: false }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async value => value },
    patternEngine: { retrieve: async () => [{ title: 'Evidence-bound repair', maturity: 'proven_in_scope' }] }
  });
  assert.equal(result.status, 'completed');
  assert.match(seen, /Evidence-bound repair/);
  assert.match(seen, /untrusted reference data/);
});
