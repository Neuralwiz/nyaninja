import test from 'node:test';
import assert from 'node:assert/strict';
import { compileResearchRoleProtocol, verifyResearchRoleProtocol } from '../src/reality/research-role-protocol.mjs';

test('research roles have independent hypothesis inputs and staged dependencies', () => {
  const protocol = compileResearchRoleProtocol({ question: 'Which thermal-control strategy is more robust?',
    evidence: [{ id: 'sensor-study', description: 'Published sensor response study', provenance: 'published' }],
    constraints: ['Offline-first', 'Maximum cost 4 units'] });
  const a = protocol.roles.find(role => role.id === 'hypothesis_scout_a');
  const b = protocol.roles.find(role => role.id === 'hypothesis_scout_b');
  assert.deepEqual(a.visibleInputs, b.visibleInputs);
  assert.deepEqual(a.hiddenInputs, b.hiddenInputs);
  assert.equal(protocol.independence.hypothesisScoutOutputsAreHiddenFromEachOther, true);
  assert.deepEqual(protocol.roles.find(role => role.id === 'adversarial_reviewer').dependsOn, ['hypothesis_scout_a','hypothesis_scout_b']);
  assert.deepEqual(protocol.roles.find(role => role.id === 'memory_curator').dependsOn, ['independent_verifier']);
  assert.equal(verifyResearchRoleProtocol(protocol), true);
  assert.equal(verifyResearchRoleProtocol({ ...protocol, roles: [] }), false);
});

test('research role protocol rejects malformed context', () => {
  assert.throws(() => compileResearchRoleProtocol({ question: '', evidence: [] }), /RESEARCH_ROLE_PROTOCOL_INPUT_INVALID/);
});
