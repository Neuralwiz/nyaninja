import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateGameQualityExperiment, evaluateGameQualityRuntimeExperiment } from '../src/core/game-quality-director.mjs';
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

test('runtime quality director preserves artifact identity and requires project evidence', () => {
  const receipt = (id, fps) => ({projectId:'game-a',artifactDigest:id.repeat(64),scenarioDigest:'c'.repeat(64),status:'observed',metrics:{fps}});
  const input = {
    decisionInput:{contract:{intent:'Improve frame rate',objectives:[{id:'fps',outcome:'Stable frame rate',importance:1}]},observations:[],actions:[]},
    objectives:[{id:'fps',direction:'max'}],baseline:receipt('a',30),candidate:receipt('b',60)
  };
  const result = evaluateGameQualityRuntimeExperiment(input);
  assert.equal(result.comparison.candidateDigest,'b'.repeat(64));
  assert.equal(result.comparison.recommendation,'review_candidate');
  assert.equal(result.recommendation,'collect_evidence');
  assert.equal(result.promotionAuthorized,false);
  assert.throws(()=>evaluateGameQualityRuntimeExperiment({...input,candidate:{...input.candidate,projectId:'other'}}),TypeError);
});

test('only candidate-bound observed evidence can close runtime quality gaps', () => {
  const receipt = (id, fps) => ({projectId:'game-a',artifactDigest:id.repeat(64),scenarioDigest:'c'.repeat(64),status:'observed',metrics:{fps}});
  const input = {
    decisionInput:{contract:{intent:'Improve frame rate',objectives:[{id:'fps',outcome:'Stable frame rate',importance:1}]},observations:[{objectiveId:'fps',status:'verified',impact:1,confidence:1,evidence:[{kind:'runtime_diagnostic',ref:'fps-proof',status:'observed',artifactDigest:'a'.repeat(64)}]}],actions:[]},
    objectives:[{id:'fps',direction:'max'}],baseline:receipt('a',30),candidate:receipt('b',60)
  };
  assert.equal(evaluateGameQualityRuntimeExperiment(input).recommendation,'collect_evidence');
  input.decisionInput.observations[0].evidence[0].artifactDigest='b'.repeat(64);
  const result=evaluateGameQualityRuntimeExperiment(input);
  assert.equal(result.recommendation,'review_candidate');
  assert.equal(result.promotionAuthorized,false);
});
