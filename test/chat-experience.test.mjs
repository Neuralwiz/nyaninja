import test from 'node:test';
import assert from 'node:assert/strict';
import { chatConversationGuidance, chatFailureMessage } from '../src/core/chat-experience.mjs';
test('chat guidance prioritizes natural conversation and keeps routine questions out of agent workflows', () => {
 const guidance=chatConversationGuidance({webSearchEnabled:true});
 assert.match(guidance,/normal conversation/i); assert.match(guidance,/ordinary questions/i);
 assert.match(guidance,/Never expose internal error codes/i); assert.match(guidance,/Web search is enabled/i);
});
test('chat failures are translated into useful localized messages instead of internal codes', () => {
 const message=chatFailureMessage('AGENT_RUN_FAILED','Kan du förklara webagenten?');
 assert.match(message,/Något oväntat avbröt körningen/); assert.doesNotMatch(message,/AGENT_RUN_FAILED/);
 assert.match(chatFailureMessage('XAI_RATE_LIMITED','Can you help?'),/temporarily busy/i);
});
test('approval and cancellation messages explain the boundary without pretending the action ran', () => {
 assert.match(chatFailureMessage('OWNER_APPROVAL_REQUIRED','Ska du publicera?'),/inte utfört åtgärden/);
 assert.match(chatFailureMessage('OWNER_CANCELLED','Stop'),/stopped the run/i);
});
