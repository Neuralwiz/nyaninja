import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateGameQualityExperiment } from '../src/core/game-quality-director.mjs';
test('quality experiment compares metrics without granting promotion', () => {
  const result = evaluateGameQualityExperiment({
    decisionInput: {contract:{intent:'Improve frame rate',objectives:[{id:'fps',outcome:'Stable frame rate',importance:1}]},observations:[],actions:[]},
    objectives:[{id:'fps',direction:'max'}],baseline:{fps:30},candidate:{fps:60}
  });
  assert.equal(result.decision.status,'evidence_required');
  assert.equal(result.comparison.recommendation,'review_candidate');
  assert.equal(result.recommendation,'collect_evidence');
  assert.equal(result.promotionAuthorized,false);
});
