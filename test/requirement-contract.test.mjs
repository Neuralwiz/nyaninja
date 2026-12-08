import test from 'node:test';
import assert from 'node:assert/strict';
import { validateRequirementContract } from '../src/core/requirement-contract.mjs';

test('creates a project-agnostic contract for observable web-app requirements', () => {
  const goal = 'Build a web app with sign-in, a searchable project list, and an accessible keyboard workflow.';
  const contract = validateRequirementContract({ objectives: [
    { id: 'sign-in', sourceText: 'sign-in', outcome: 'A user can authenticate and sign out', importance: 1 },
    { id: 'search-projects', sourceText: 'searchable project list', outcome: 'Search filters visible projects', importance: 0.8 },
    { id: 'keyboard-access', sourceText: 'accessible keyboard workflow', outcome: 'Primary actions work without a pointer', importance: 0.9 }
  ] }, goal);
  assert.equal(contract.schema, 'nyaninja/requirement-contract/v1');
  assert.equal(contract.objectives.length, 3);
  assert.match(contract.digest, /^[a-f0-9]{64}$/);
  assert.equal(contract.sourceDigest.length, 64);
});

test('rejects invented, duplicated and malformed project requirements', () => {
  const goal = 'Build an API with rate limits.';
  assert.throws(() => validateRequirementContract({ objectives: [
    { id: 'unasked', sourceText: 'send cryptocurrency', outcome: 'Transfer works', importance: 1 }
  ] }, goal), /REQUIREMENT_OBJECTIVE_INVALID/);
  assert.throws(() => validateRequirementContract({ objectives: [
    { id: 'rate-limit', sourceText: 'rate limits', outcome: 'Requests are bounded', importance: 1 },
    { id: 'rate-limit', sourceText: 'API with rate limits', outcome: 'Second outcome', importance: 0.5 }
  ] }, goal), /REQUIREMENT_OBJECTIVE_DUPLICATE/);
  assert.throws(() => validateRequirementContract({ objectives: [] }, goal), /REQUIREMENT_OBJECTIVES_INVALID/);
});
