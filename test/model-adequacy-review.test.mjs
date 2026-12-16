import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewModelAdequacy, verifyModelAdequacyReview } from '../src/reality/model-adequacy-review.mjs';
import { createModelAdequacyReviewTool } from '../src/core/mission-model-adequacy-tool.mjs';

const model = {
  id: 'mars-resource-screen', version: '2.0.0', domain: 'conceptual daily habitat resource accounting',
  operatingEnvelope: { crew: { min: 1, max: 8, unit: 'persons' }, missionDays: { min: 1, max: 365, unit: 'days' } },
  supportedOutputs: ['water_reserve', 'oxygen_reserve'],
  requiredInputs: [
    { id: 'crew', unit: 'persons', provenance: 'published_estimate', sourceRef: 'crew manifest rev A' },
    { id: 'water_demand', unit: 'kg/day', provenance: 'assumption' },
    { id: 'oxygen_demand', unit: 'kg/day', provenance: 'missing' }
  ],
  knownLimitations: ['No fluid chemistry', 'No crew physiology'],
  validation: { level: 'L1', benchmarkCount: 0, independentVerification: false, sensitivityCharacterized: false }
};
const question = { operatingPoint: { crew: 4, missionDays: 180 }, requestedOutputs: ['water_reserve'], decisionImpact: 'exploratory' };

test('model reviewer identifies missing provenance and proposes evidence-gathering experiments', () => {
  const result = reviewModelAdequacy({ model, question });
  assert.equal(result.disposition, 'insufficient_model');
  assert.deepEqual(result.findings.weakProvenance.map(row => row.id), ['water_demand','oxygen_demand']);
  assert.ok(result.proposedNextExperiments.some(row => row.kind === 'parameter_provenance'));
  assert.ok(result.proposedNextExperiments.some(row => row.kind === 'independent_verification'));
  assert.equal(verifyModelAdequacyReview(result), true);
});

test('out-of-envelope requests and safety-critical impact fail closed', () => {
  const result = reviewModelAdequacy({ model, question: { ...question,
    operatingPoint: { crew: 12, missionDays: 400 }, decisionImpact: 'safety_critical',
    requestedOutputs: ['crew_health'] } });
  assert.equal(result.disposition, 'insufficient_model');
  assert.equal(result.findings.outOfEnvelope.length, 2);
  assert.deepEqual(result.findings.unsupportedOutputs, ['crew_health']);
  assert.ok(result.blockingReasons.includes('safety_critical_decisions_are_out_of_scope_for_this_reviewer'));
});

test('review receipt rejects tampering and Mission tool journals verified metadata review', async () => {
  assert.throws(() => createModelAdequacyReviewTool(), /MODEL_ADEQUACY_EMITTER_REQUIRED/);
  const events = [];
  const tool = createModelAdequacyReviewTool({ emit: event => events.push(event) });
  const receipt = await tool.execute({ model, question });
  assert.match(receipt.reviewSha256, /^[a-f0-9]{64}$/);
  assert.equal(events[0].type, 'mission.model_adequacy_reviewed');
  assert.equal(events[0].reviewSha256, receipt.reviewSha256);
  assert.equal(verifyModelAdequacyReview({ ...reviewModelAdequacy({ model, question }), disposition: 'approved' }), false);
});
