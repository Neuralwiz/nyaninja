import test from 'node:test';
import assert from 'node:assert/strict';
import {
  adviseGameStructure,
  compareGameStructure,
  extractGameStructure
} from '../src/core/game-structural-intelligence.mjs';

test('cosmetic changes do not imply structural novelty', () => {
  const a = { title: 'A', mechanics: [{ rules: [{ op: 'move', speed: 2 }] }] };
  const b = { title: 'B', mechanics: [{ rules: [{ speed: 2, op: 'move', description: 'new' }] }] };
  assert.equal(compareGameStructure(a, b).dimensions.mechanics.distance, 0);
});

test('different component types remain distinct', () => {
  const a = { entities: [{ components: { health: { value: 1 } } }] };
  const b = { entities: [{ components: { mana: { value: 1 } } }] };
  assert.equal(compareGameStructure(a, b).dimensions.components.distance, 1);
});

test('missing evidence is unknown', () => {
  assert.equal(compareGameStructure({}, {}).status, 'unknown');
  assert.equal(compareGameStructure({}, { mechanics: [{ rules: [{ op: 'move' }] }] }).dimensions.mechanics.distance, null);
});

test('continuation reports retained and added mechanics without imposing novelty', () => {
  const a = { mechanics: [{ rules: [{ op: 'move' }] }] };
  const b = { mechanics: [{ rules: [{ op: 'move' }, { op: 'jump' }] }] };
  const result = compareGameStructure(a, b);
  assert.equal(result.advisory, true);
  assert.deepEqual(result.dimensions.mechanics, {
    distance: 0.5, leftCount: 1, rightCount: 2, sharedCount: 1, addedCount: 1, removedCount: 0, evidence: 'comparable'
  });
  assert.equal(result.dimensions.verbs.evidence, 'missing');
  assert.equal(compareGameStructure({}, b).dimensions.mechanics.evidence, 'one_sided');
});

const puzzle = {
  digest: 'a'.repeat(64),
  gameDesign: {
    genre: 'sokoban-like puzzle',
    genreEvidence: 'puzzle',
    certainty: 'explicit',
    coreLoop: 'push crates onto marked tiles until the chamber is solved',
    coreLoopEvidence: 'push crates',
    visualDirection: 'inked stone rooms',
    constraints: ['undo is always available'],
    forbiddenPatterns: ['combat'],
    readiness: 'ready',
    blockingQuestion: null
  },
  objectives: [
    { id: 'push', sourceText: 'push crates', outcome: 'crates can be pushed onto goal tiles', importance: 1 }
  ]
};

const racer = {
  digest: 'b'.repeat(64),
  gameDesign: {
    genre: 'time-trial racer',
    genreEvidence: 'racer',
    certainty: 'explicit',
    coreLoop: 'steer a craft through gates and beat the lap clock',
    coreLoopEvidence: 'lap clock',
    visualDirection: 'sunlit canyon track',
    constraints: ['reset returns to the last gate'],
    forbiddenPatterns: ['inventory'],
    readiness: 'ready',
    blockingQuestion: null
  },
  objectives: [
    { id: 'lap', sourceText: 'lap clock', outcome: 'a lap ends only after every gate is crossed', importance: 1 }
  ]
};

test('NyaNinja requirement contracts compare by core loop and objectives, not genre labels', () => {
  const restyle = {
    ...puzzle,
    digest: 'c'.repeat(64),
    gameDesign: { ...puzzle.gameDesign, genre: 'quiet chamber puzzle', visualDirection: 'painted clay rooms' }
  };
  const cosmetic = compareGameStructure(extractGameStructure(puzzle).spec, extractGameStructure(restyle).spec);
  assert.equal(cosmetic.dimensions.verbs.distance, 0);
  assert.equal(cosmetic.dimensions.mechanics.distance, 0);

  const distinct = compareGameStructure(extractGameStructure(puzzle).spec, extractGameStructure(racer).spec);
  assert.equal(distinct.status, 'observed');
  assert.equal(distinct.dimensions.verbs.distance, 1);
  assert.ok(distinct.dimensions.mechanics.distance > 0);
});

test('advisory comparison stays unknown without structure and never requires novelty', () => {
  const missing = adviseGameStructure({ current: {}, priors: [puzzle] });
  assert.equal(missing.status, 'unknown');
  assert.equal(missing.reason, 'MISSING_STRUCTURE_EVIDENCE');
  assert.equal(missing.noveltyRequired, false);

  const continuation = adviseGameStructure({
    current: puzzle,
    priors: [puzzle],
    continuation: true
  });
  assert.equal(continuation.advisory, true);
  assert.equal(continuation.continuation, true);
  assert.equal(continuation.noveltyRequired, false);
  assert.equal(continuation.comparisons[0].comparison.dimensions.verbs.distance, 0);

  const fresh = adviseGameStructure({ current: racer, priors: [puzzle, racer].slice(0, 8) });
  assert.equal(fresh.status, 'observed');
  assert.equal(fresh.comparedCount, 2);
  assert.equal(fresh.comparisons[0].comparison.dimensions.verbs.distance, 1);
});

test('inspector source signals contribute component evidence without becoming runtime proof', () => {
  const extracted = extractGameStructure({
    gameplaySignals: [
      { id: 'movement', status: 'source_signal_found' },
      { id: 'combat', status: 'not_observed_in_inspected_files' }
    ]
  });
  assert.equal(extracted.status, 'observed');
  const compared = compareGameStructure(extracted.spec, {
    gameplaySignals: [{ id: 'inventory_or_items', status: 'source_signal_found' }]
  });
  assert.equal(compared.dimensions.components.distance, 1);
});
