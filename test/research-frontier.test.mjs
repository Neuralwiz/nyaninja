import test from 'node:test';
import assert from 'node:assert/strict';
import {
  rankResearchFrontier,
  verifyResearchFrontier,
  calibrateResearchFrontier
} from '../src/reality/research-frontier.mjs';
import {
  extractExternalResearchMechanisms,
  verifyExternalResearchExtract
} from '../src/reality/external-research-extract.mjs';

const questions = [
  { id: 'journal-recovery', question: 'Can verified research history be recovered from the journal?', frequency: 0.9, consequence: 0.8, uncertainty: 0.7, potentialImprovement: 0.75, experimentCostUnits: 1 },
  { id: 'repeat-search', question: 'Repeat the same web search with no new observations?', frequency: 0.4, consequence: 0.2, uncertainty: 0.2, potentialImprovement: 0.1, experimentCostUnits: 4 },
  { id: 'tool-gating', question: 'Are research tools withheld from self-improvement missions?', frequency: 0.6, consequence: 0.6, uncertainty: 0.5, potentialImprovement: 0.4, experimentCostUnits: 2 }
];

test('research frontier ranks high-consequence uncertain questions and defers repeats', () => {
  const frontier = rankResearchFrontier({
    questions,
    priorEvidence: [{ questionId: 'repeat-search', verdict: 'repeated_without_new_evidence' }],
    maxSelected: 2
  });
  assert.equal(verifyResearchFrontier(frontier), true);
  assert.equal(frontier.selected[0], 'journal-recovery');
  assert.ok(frontier.deferred.includes('repeat-search'));
  assert.equal(frontier.ranked.find(item => item.id === 'repeat-search').admission, 'deferred_no_new_information');
});

test('frontier calibration moves biased estimates toward later observations', () => {
  const calibrated = calibrateResearchFrontier({
    predicted: { frequency: 0.9, consequence: 0.8, uncertainty: 0.7, potentialImprovement: 0.75, experimentCostUnits: 1 },
    observed: { frequency: 0.4, consequence: 0.8, uncertainty: 0.3, potentialImprovement: 0.5, experimentCostUnits: 3 }
  });
  assert.equal(calibrated.samples, 1);
  assert.ok(calibrated.frequencyBias < 0);
  assert.ok(calibrated.uncertaintyBias < 0);
  assert.ok(calibrated.costBias > 0);
});

test('external research extracts mechanisms and rejects imported code', () => {
  const extract = extractExternalResearchMechanisms({
    question: 'How should durable agents recover verified history?',
    sources: [
      {
        id: 'event-sourcing',
        title: 'Event sourcing recovery',
        locator: 'https://martinfowler.com/eaaDev/EventSourcing.html',
        license: 'unknown',
        mechanism: 'Rebuild state by replaying an append-only event log.',
        principle: 'Derived views are disposable; the log remains authoritative.',
        applicability: 'Mission journals that already store verification receipts.',
        reproducible: true,
        contradicts: ['model-memory']
      },
      {
        id: 'model-memory',
        title: 'Prompt-only reconstruction',
        locator: 'https://example.com/prompt-memory',
        license: 'unknown',
        mechanism: 'Ask the model to restate prior findings from conversation context.',
        principle: 'Working memory is treated as the system of record.',
        applicability: 'Short sessions without durable receipts.',
        reproducible: false,
        contradicts: ['event-sourcing']
      }
    ]
  });
  assert.equal(verifyExternalResearchExtract(extract), true);
  assert.equal(extract.importedCode, false);
  assert.equal(extract.contradictions.length, 2);
  assert.throws(() => extractExternalResearchMechanisms({
    question: 'How should durable agents recover verified history?',
    sources: [{
      id: 'copied-patch', title: 'Patch', locator: 'https://example.com/patch', license: 'MIT',
      mechanism: '```js\nsteal()\n```', principle: 'Copy the code.', applicability: 'Anywhere.',
      reproducible: false
    }]
  }), /EXTERNAL_RESEARCH_CODE_IMPORT_FORBIDDEN/);
});
