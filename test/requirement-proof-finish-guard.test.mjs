import test from 'node:test';
import assert from 'node:assert/strict';
import { requirementProofFinishGuard } from '../src/core/requirement-proof-finish-guard.mjs';

test('unregistered engineering requirements cannot finish as verified', () => {
  const nudge = requirementProofFinishGuard({
    status: 'not_registered',
    recommendation: 'register_requirements',
    reason: 'OWNER_REQUIREMENT_CONTRACT_NOT_REGISTERED'
  });
  assert.equal(nudge.reason, 'OWNER_REQUIREMENT_CONTRACT_NOT_REGISTERED');
  assert.equal(nudge.nextTool, 'project_register_requirements');
  assert.match(nudge.message, /not verified/);
});

test('a committed plan still needs independent requirement proof', () => {
  const nudge = requirementProofFinishGuard({
    status: 'evaluated',
    recommendation: 'execute_committed_mission',
    reason: 'REMAINING_REQUIREMENTS',
    summary: { remaining: 1 }
  });
  assert.equal(nudge.nextTool, 'mission_execute_committed');
});

test('only fully verified remaining-zero proof clears the finish guard', () => {
  assert.equal(requirementProofFinishGuard({
    recommendation: 'no_requirement_work_remaining',
    reason: 'ALL_REQUIREMENTS_VERIFIED',
    summary: { remaining: 0 },
    journalIntegrity: 'verified'
  }), null);
  assert.ok(requirementProofFinishGuard({
    recommendation: 'no_requirement_work_remaining',
    reason: 'ALL_REQUIREMENTS_VERIFIED',
    summary: { remaining: 0 }
  }));
  assert.ok(requirementProofFinishGuard({
    recommendation: 'no_requirement_work_remaining',
    reason: 'ALL_REQUIREMENTS_VERIFIED',
    summary: { remaining: 1 }
  }));
});

test('unavailable requirement control fails closed', () => {
  const nudge = requirementProofFinishGuard(null);
  assert.equal(nudge.reason, 'MISSION_REQUIREMENT_CONTROL_UNAVAILABLE');
});
