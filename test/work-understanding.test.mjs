import test from 'node:test';
import assert from 'node:assert/strict';
import {
  composeTurnWorkUnderstanding,
  composeWorkUnderstanding,
  ownerClarificationAnswer,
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
  assert.match(ownerClarificationAnswer(understanding), /Vilken specifik artefakt/);
});

test('a Studio workspace debug request does not ask which GitHub repository to inspect', () => {
  const understanding = composeWorkUnderstanding({
    goal: 'Debug this codebase and fix the failing tests. Change strategy if the first fix fails.'
  });
  assert.equal(understanding.knowledgeGaps.includes('repository_identity'), false);
  assert.equal(understanding.proceedWithoutClarification, true);
});

test('a later owner message can fill a repository gap without dropping the original goal', () => {
  const filled = composeTurnWorkUnderstanding({
    goal: 'Inspect the repository source',
    message: 'Use Neuralwiz/nyaninja and read src/runner/chat-http-handler.mjs'
  });
  assert.equal(filled.proceedWithoutClarification, true);
  assert.match(filled.objective, /Inspect the repository source/);
  const ownProduct = composeTurnWorkUnderstanding({
    goal: 'Inspect nyaninja source for the chat handler',
    message: 'Inspect nyaninja source for the chat handler',
    repositoryKnown: true
  });
  assert.equal(ownProduct.knowledgeGaps.includes('repository_identity'), false);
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

test('resource references leave independent operations available to Operator', () => {
  for (const goal of [
    'Debug mission history locally. Compare with GitHub issue 42 if available.',
    'Inspect browser observations and verify Blender, Linux and Godot in the workspace.',
    'Debug this project and inspect repo evidence if available',
    'Build this website in the workspace'
  ]) {
    const work = composeWorkUnderstanding({ goal });
    assert.equal(ownerClarificationAnswer(work), null, goal);
  }
});
