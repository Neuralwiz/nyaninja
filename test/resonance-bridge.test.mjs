import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { buildResonanceField, formatResonanceField } from '../src/core/resonance-bridge.mjs';

function registry() {
  return new ToolRegistry()
    .register({
      name: 'inspect_repository', description: 'Inspect repository files and source code.',
      risk: 'read', capabilities: ['repository.read'], effects: ['workspace.observe'],
      execute: async () => ({ status: 'completed' })
    })
    .register({
      name: 'inspect_browser', description: 'Inspect browser pages and visible interface.',
      risk: 'read', capabilities: ['browser.read'], effects: ['workspace.observe', 'visual.observe'],
      execute: async () => ({ status: 'completed' })
    })
    .register({
      name: 'publish_release', description: 'Publish an external release.',
      risk: 'external', capabilities: ['release.publish'], effects: ['network.write'],
      execute: async () => ({ status: 'completed' })
    })
    .register({
      name: 'disabled_probe', description: 'Unavailable probe.',
      risk: 'read', capabilities: ['repository.read'], availability: false,
      execute: async () => ({ status: 'completed' })
    });
}

const receipt = (name, status, seq) => ({
  id: 'r' + seq, seq, runId: 'resonance-test', kind: 'tool', name, status,
  hash: String(seq).padStart(64, '0')
});

test('resonance field ranks eligible capabilities and is deterministic/advisory', () => {
  const tools = registry();
  const input = {
    goal: 'Inspect repository source files and understand code structure.',
    registry: tools,
    toolCapabilities: ['repository.read', 'browser.read', 'release.publish'],
    journalEntries: [receipt('inspect_repository', 'completed', 1)]
  };
  const first = buildResonanceField(input);
  const second = buildResonanceField(input);
  assert.deepEqual(first, second);
  assert.equal(first.schema, 'nyaninja/resonance-bridge/v1');
  assert.equal(first.status, 'calibrated_advisory_field');
  assert.equal(first.focus[0].tool, 'inspect_repository');
  assert.equal(first.focus.some(item => item.tool === 'disabled_probe'), false);
  assert.equal(first.regulation.actionTaken, false);
  assert.equal(first.regulation.policyOverride, false);
  assert.equal(first.semantics.authority, 'advisory_only');
  assert.match(formatResonanceField(first), /trusted Policy/);
});

test('repeated non-progress is inhibited while uncertain receipts never become success', () => {
  const tools = registry();
  const rows = [
    receipt('inspect_browser', 'failed', 1),
    receipt('inspect_browser', 'unknown', 2),
    receipt('inspect_browser', 'not_run', 3)
  ];
  const field = buildResonanceField({
    goal: 'Inspect browser page',
    registry: tools,
    toolCapabilities: ['browser.read'],
    journalEntries: rows
  });
  const damped = field.damped.find(item => item.tool === 'inspect_browser');
  assert.ok(damped);
  assert.equal(damped.inhibited, true);
  assert.equal(damped.recentSuccesses, 0);
  assert.equal(damped.recentUncertain, 2);
  assert.equal(damped.noProgressStreak, 3);
  assert.equal(field.focus.some(item => item.tool === 'inspect_browser'), false);
});

test('cross-domain resonance only proposes analogies from previously successful tools', () => {
  const tools = registry();
  const field = buildResonanceField({
    goal: 'Inspect browser interface',
    registry: tools,
    toolCapabilities: ['repository.read', 'browser.read'],
    journalEntries: [receipt('inspect_repository', 'completed', 1)]
  });
  const analogy = field.analogies.find(item =>
    item.fromTool === 'inspect_repository' && item.toTool === 'inspect_browser');
  assert.ok(analogy);
  assert.deepEqual(analogy.sharedEffects, ['workspace.observe']);
  assert.equal(analogy.status, 'analogy_candidate_requires_validation');
  assert.equal(analogy.executionAuthority, 'none');
});

test('resonance field rejects malformed input and never invents tools', () => {
  assert.throws(() => buildResonanceField({ goal: 7 }), /RESONANCE_GOAL_INVALID/);
  const field = buildResonanceField({ goal: 'anything', registry: registry(), toolCapabilities: [] });
  assert.equal(field.candidateCount, 0);
  assert.equal(field.status, 'no_eligible_capabilities');
  assert.deepEqual(field.analogies, []);
});
