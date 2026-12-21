import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findOwnerDecisionAnswer, findOwnerDecisionRequest, latestPausedOwnerRun,
  normalizeOwnerContinuation, normalizeOwnerQuestion, ownerContinuationNote, ownerDecisionId
} from '../src/core/owner-decision.mjs';

test('owner questions keep one recommended option and a stable decision id', () => {
  const decision = normalizeOwnerQuestion({
    prompt: 'Vilken miljö ska jag använda?',
    options: [
      { id: 'staging', label: 'Staging' },
      { id: 'prod', label: 'Produktion', recommended: true }
    ]
  }, { runId: 'run-1' });
  assert.equal(decision.options.filter(option => option.recommended).length, 1);
  assert.equal(decision.options.find(option => option.id === 'prod').recommended, true);
  assert.equal(decision.decisionId, ownerDecisionId({
    runId: 'run-1', prompt: decision.prompt, options: decision.options
  }));
  assert.equal(decision.allowOther, true);
});

test('owner questions without a recommended flag mark the first option', () => {
  const decision = normalizeOwnerQuestion({
    prompt: 'Fortsätt?',
    options: ['Ja', 'Nej']
  }, { runId: 'run-2' });
  assert.equal(decision.options[0].recommended, true);
  assert.equal(decision.options[1].recommended, false);
});

test('continuations bind to an exact permit or recorded choice', () => {
  assert.deepEqual(normalizeOwnerContinuation({
    kind: 'approval', permitId: 'permit_abcdefghijklmnop', actionDigest: 'a'.repeat(64)
  }), { kind: 'approval', permitId: 'permit_abcdefghijklmnop', actionDigest: 'a'.repeat(64) });
  assert.deepEqual(normalizeOwnerContinuation({
    kind: 'choice', decisionId: 'd_' + 'b'.repeat(32), optionId: 'staging'
  }), { kind: 'choice', decisionId: 'd_' + 'b'.repeat(32), optionId: 'staging', otherText: null });
  assert.throws(() => normalizeOwnerContinuation({ kind: 'choice', decisionId: 'nope', optionId: 'staging' }), /OWNER_CONTINUATION_DECISION_INVALID/);
  assert.throws(() => normalizeOwnerContinuation({ kind: 'approval', permitId: 'short', actionDigest: 'a'.repeat(64) }), /OWNER_CONTINUATION_PERMIT_INVALID/);
});

test('a paused approval or choice is the only resumable owner wait', () => {
  const decisionId = 'd_' + 'c'.repeat(32);
  const events = [
    { seq: 1, type: 'mission.accepted', payload: { goal: 'Publicera utkastet' } },
    { seq: 2, type: 'mission.agent_run_started', payload: { runId: 'run-wait' } },
    { seq: 3, type: 'mission.agent_run_completed', payload: { runId: 'run-wait', status: 'awaiting_input' } },
    { seq: 4, type: 'mission.assistant_response', payload: {
      runId: 'run-wait', status: 'awaiting_input', message: 'Välj miljö',
      ownerDecisions: [{ decisionId, prompt: 'Vilken miljö?', options: [{ id: 'staging', label: 'Staging', recommended: true }, { id: 'prod', label: 'Produktion' }] }]
    } },
    { seq: 5, type: 'mission.message_received', actor: { kind: 'owner', id: 'studio-owner-decision' }, payload: { message: 'Staging', decisionId, optionId: 'staging' } }
  ];
  assert.equal(latestPausedOwnerRun(events).runId, 'run-wait');
  assert.equal(findOwnerDecisionRequest(events, decisionId).prompt, 'Vilken miljö?');
  assert.equal(findOwnerDecisionAnswer(events, decisionId).optionId, 'staging');
  assert.match(ownerContinuationNote({ kind: 'choice', decisionId, optionId: 'staging' }, findOwnerDecisionAnswer(events, decisionId)), /Staging/);
});
