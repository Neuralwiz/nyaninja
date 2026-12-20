import test from 'node:test';
import assert from 'node:assert/strict';
import { compareExperiment } from '../src/core/experiment-comparison.mjs';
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
