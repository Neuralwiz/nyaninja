import test from 'node:test';
import assert from 'node:assert/strict';
import { compareExperiment, compareRuntimeExperiment } from '../src/core/experiment-comparison.mjs';
const objectives = [{id:'latency',direction:'min',tolerance:2},{id:'fps',direction:'max',tolerance:1}];
const baseline = {latency:20,fps:50};
for (const [candidate, expected] of [
  [{latency:15,fps:60},'review_candidate'],
  [{latency:15,fps:40},'retain_baseline'],
  [{latency:15},'collect_evidence'],
  [{latency:19,fps:51},'retain_baseline'],
  [{latency:NaN,fps:60},'collect_evidence']
]) test(expected + JSON.stringify(candidate), () => assert.equal(compareExperiment({objectives,baseline,candidate}).recommendation,expected));
test('rejects duplicate objectives',()=>assert.throws(()=>compareExperiment({objectives:[objectives[0],objectives[0]],baseline,candidate:baseline}),TypeError));

const receipt = (artifact, overrides = {}) => ({
  projectId: 'game-a', environmentDigest: 'e'.repeat(64), artifactDigest: artifact.repeat(64),
  scenarioDigest: 'c'.repeat(64), status: 'observed', metrics: baseline, ...overrides
});
test('runtime comparison binds both artifacts and scenario', () => {
  const result = compareRuntimeExperiment({objectives,baseline:receipt('a'),candidate:receipt('b',{metrics:{latency:15,fps:60}})});
  assert.equal(result.recommendation,'review_candidate');
  assert.equal(result.baselineDigest,'a'.repeat(64));
  assert.equal(result.candidateDigest,'b'.repeat(64));
  assert.equal(result.scenarioDigest,'c'.repeat(64));
  assert.equal(result.projectId,'game-a');
});
for (const [name, candidate] of [
  ['different environment',receipt('b',{environmentDigest:'f'.repeat(64)})],
  ['missing environment',receipt('b',{environmentDigest:undefined})],
  ['different project',receipt('b',{projectId:'game-b'})],
  ['different scenario',receipt('b',{scenarioDigest:'d'.repeat(64)})],
  ['same artifact',receipt('a')],
  ['unobserved result',receipt('b',{status:'not_run'})],
  ['invalid digest',receipt('b',{artifactDigest:'fake'})]
]) test('runtime comparison rejects '+name,()=>assert.throws(()=>compareRuntimeExperiment({objectives,baseline:receipt('a'),candidate}),TypeError));
test('runtime comparison does not invent missing measurements',()=>{
  assert.equal(compareRuntimeExperiment({objectives,baseline:receipt('a'),candidate:receipt('b',{metrics:{latency:15}})}).recommendation,'collect_evidence');
});

test('rejects sparse objective lists rather than approving incomplete comparisons', () => {
  const sparse = [objectives[0], , objectives[1]];
  assert.throws(() => compareExperiment({objectives:sparse,baseline,candidate:{latency:15,fps:60}}), /invalid objective/);
  assert.throws(() => compareExperiment({objectives:Array(1),baseline,candidate:baseline}), /invalid objective/);
});
