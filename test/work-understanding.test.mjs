import test from 'node:test';
import assert from 'node:assert/strict';
import {
  composeWorkUnderstanding,
  renderWorkUnderstanding,
  resolveOperatingMode,
  workUnderstandingFromEvents
} from '../src/core/work-understanding.mjs';

test('substantial engineering assignments become coworker work understanding', () => {
  const understanding = composeWorkUnderstanding({
    goal: 'Inspect Neuralwiz/nyaninja, find one real defect, repair it, run tests and report what changed.',
    projectId: 'a'.repeat(32),
    missionId: 'mission-1'
  });
  assert.equal(understanding.schema, 'nyaninja/work-understanding/v1');
  assert.equal(understanding.operatingMode, 'coworker');
  assert.equal(understanding.riskClassification, 'code_modification');
  assert.equal(understanding.approvalRequired, false);
  assert.ok(understanding.requiredCapabilities.includes('repository_inspect'));
  assert.equal(understanding.proceedWithoutClarification, true);
  assert.equal(understanding.authority, 'projection_only');
  assert.match(renderWorkUnderstanding(understanding), /WORK UNDERSTANDING/);
});

test('candidate and apprentice modes are inferred without creating a second runtime', () => {
  assert.equal(resolveOperatingMode('You are a job candidate. Debug this repository.'), 'candidate');
  assert.equal(resolveOperatingMode('Act as an apprentice and learn this unfamiliar task.'), 'apprentice');
  assert.equal(resolveOperatingMode('Explain DNS'), 'conversation');
});

test('underspecified assignments ask one focused question', () => {
  const understanding = composeWorkUnderstanding({ goal: 'Fix it' });
  assert.equal(understanding.proceedWithoutClarification, false);
  assert.match(understanding.clarificationQuestion, /Which specific artifact/);
});

test('publication requests require approval and stored understanding is reused', () => {
  const understanding = composeWorkUnderstanding({
    goal: 'Publish the verified patch to GitHub after tests pass.'
  });
  assert.equal(understanding.riskClassification, 'publication');
  assert.equal(understanding.approvalRequired, true);
  const restored = workUnderstandingFromEvents([
    { type: 'mission.understanding_started', payload: { workUnderstanding: understanding } }
  ]);
  assert.equal(restored.digest, understanding.digest);
});
