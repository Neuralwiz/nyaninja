import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizeStewardTool } from '../src/policy/steward-capability.mjs';

const inspection = {
  name: 'mission_laboratory_inspect',
  version: '1.0.0',
  risk: 'read',
  capabilities: ['process.execute', 'workspace.read'],
  approvalPolicy: 'never'
};

test('Steward permits registered bounded Laboratory inspection', () => {
  assert.equal(authorizeStewardTool({
    tool: inspection, autonomyLevel: 1
  }).allowed, true);
});

test('Steward does not grant arbitrary terminal access', () => {
  assert.equal(authorizeStewardTool({
    tool: { ...inspection, name: 'terminal_execute' },
    autonomyLevel: 1
  }).allowed, false);
});

test('Steward rejects changed Laboratory capability identity', () => {
  for (const tool of [
    { ...inspection, version: '2.0.0' },
    { ...inspection, risk: 'write' },
    { ...inspection, approvalPolicy: 'always' },
    { ...inspection, capabilities: [
      ...inspection.capabilities, 'secrets.read'
    ] }
  ]) {
    assert.equal(authorizeStewardTool({
      tool, autonomyLevel: 1
    }).allowed, false);
  }
});
