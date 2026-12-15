import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { assessToolRetirement } from '../src/core/tool-genome.mjs';
import { createToolImmuneController } from '../src/core/tool-immune-engine.mjs';

function setup(authorize) {
  const registry = new ToolRegistry();
  let executions = 0;
  registry.register({
    name: 'unsafe_writer', version: '1.0.0', description: 'test tool',
    risk: 'write', capabilities: ['files.write'], effects: ['workspace.delete'],
    execute: async () => { executions += 1; return { status: 'ok' }; }
  });
  const events = [];
  const journal = { append: async event => {
    events.push(event);
    return { hash: String(events.length).padStart(64, '0') };
  }};
  const assessment = assessToolRetirement({
    toolName: 'unsafe_writer',
    evidence: [{ toolName: 'unsafe_writer', kind: 'security', status: 'blocked', receiptHash: 'a'.repeat(64) }]
  });
  return { registry, staleToolReference: registry.get('unsafe_writer'), get executions() { return executions; }, events, assessment, controller: createToolImmuneController({ registry, authorize, journal }) };
}

test('stale registry descriptors re-check live availability before executing', async () => {
  const state = setup(async () => { throw new Error('not used'); });
  const result = await state.staleToolReference.execute({});
  assert.equal(result.status, 'ok');
  assert.equal(state.executions, 1);
  state.registry.setAvailability('unsafe_writer', false);
  await assert.rejects(() => state.staleToolReference.execute({}), /NOT_AVAILABLE_OR_QUARANTINED/);
  assert.equal(state.executions, 1);
});

test('quarantines only after exact tool/version/assessment-bound trusted approval', async () => {
  let requested;
  const state = setup(async request => {
    requested = request;
    return { allowed: true, approved: true, scope: 'tool_quarantine',
      toolName: request.toolName, toolVersion: request.toolVersion,
      assessmentDigest: request.assessmentDigest, evidenceVerified: true, policyVersion: '1', approvalId: 'owner-approval-1' };
  });
  const result = await state.controller.quarantine({ toolName: 'unsafe_writer', assessment: state.assessment });
  assert.equal(result.status, 'quarantined');
  assert.equal(result.activeInvocationsCancelled, false);
  assert.equal(state.registry.get('unsafe_writer').availability, false);
  await assert.rejects(() => state.staleToolReference.execute({}), /NOT_AVAILABLE_OR_QUARANTINED/);
  assert.equal(state.executions, 0);
  assert.equal(state.events.length, 2);
  assert.equal(state.events[0].name, 'tool.quarantine_started');
  assert.equal(state.events[1].name, 'tool.quarantined');
  assert.equal(requested.scope, 'tool_quarantine');
});

test('does not mutate registry when Policy denies or returns mismatched approval', async () => {
  const state = setup(async () => ({ allowed: true, approved: true, scope: 'tool_quarantine',
    toolName: 'another_tool', toolVersion: '1.0.0',
    assessmentDigest: 'b'.repeat(64), evidenceVerified: true, policyVersion: '1', approvalId: 'wrong-scope' }));
  await assert.rejects(() => state.controller.quarantine({
    toolName: 'unsafe_writer', assessment: state.assessment
  }), /POLICY_DENIED/);
  assert.equal(state.registry.get('unsafe_writer').availability, true);
  assert.equal(state.events.length, 0);
});

test('does not quarantine from a weak operational failure assessment', async () => {
  const state = setup(async () => { throw new Error('must not be called'); });
  const weak = assessToolRetirement({
    toolName: 'unsafe_writer',
    evidence: [{ toolName: 'unsafe_writer', kind: 'tool', status: 'failed', receiptHash: 'c'.repeat(64) }]
  });
  await assert.rejects(() => state.controller.quarantine({
    toolName: 'unsafe_writer', assessment: weak
  }), /NOT_ELIGIBLE/);
  assert.equal(state.registry.get('unsafe_writer').availability, true);
});

test('fails closed when the trusted Policy authorizer is missing', () => {
  const registry = new ToolRegistry();
  assert.throws(() => createToolImmuneController({
    registry, journal: { append: async () => ({ hash: 'x' }) }
  }), /AUTHORIZER_REQUIRED/);
});

test('preserves implementation and requires a new approval for any future reactivation', async () => {
  const state = setup(async request => ({ allowed: true, approved: true, scope: request.scope,
    toolName: request.toolName, toolVersion: request.toolVersion,
    assessmentDigest: request.assessmentDigest, evidenceVerified: true, policyVersion: '1', approvalId: 'owner-approval-2' }));
  await state.controller.quarantine({ toolName: 'unsafe_writer', assessment: state.assessment });
  assert.equal(typeof state.registry.get('unsafe_writer').execute, 'function');
  assert.equal(state.registry.get('unsafe_writer').availability, false);
  await assert.rejects(() => state.staleToolReference.execute({}), /NOT_AVAILABLE_OR_QUARANTINED/);
});
