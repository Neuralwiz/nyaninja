import test from 'node:test';
import assert from 'node:assert/strict';
import { chatConversationGuidance } from '../src/core/chat-experience.mjs';
import { repositoryEngineeringGuidance } from '../src/core/repository-engineering-guidance.mjs';

test('repository engineering guidance is part of the existing Operator conversation contract', () => {
  const guidance = chatConversationGuidance();
  for (const required of [
    'REPOSITORY ENGINEERING MODE',
    'workspace_analyze_project',
    'workspace_search',
    'Establish a baseline before mutation',
    'one bounded vertical slice',
    'exact changed workspace revision',
    'unknown',
    'When asked hypothetically what you would do'
  ]) {
    assert.ok(guidance.includes(required), 'missing repository engineering rule: ' + required);
  }
});

test('repository engineering guidance extends the existing Operator without creating parallel systems', () => {
  const guidance = repositoryEngineeringGuidance();
  assert.ok(guidance.length >= 10);
  assert.ok(guidance.every(item => typeof item === 'string' && item.length > 40));
  assert.equal(guidance.some(item => /create a new agent|new scheduler|new journal/i.test(item)), false);
});
