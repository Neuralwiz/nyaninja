import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { measureMissionModelCost } from '../scripts/measure-mission-model-cost.mjs';

const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
const allow = async () => ({ allowed: true });

test('offline mission measurement uses no paid calls and keeps a stable request prefix', async () => {
  const report = await measureMissionModelCost();
  assert.equal(report.paidProviderCalls, 0);
  assert.ok(report.modelCalls >= 7);
  assert.equal(report.githubReads, 1, 'identical GitHub source reads reuse the still-valid observation');
  assert.ok(report.estimatedCostUsd > 0);
  assert.ok(report.calls.every(call => Number.isSafeInteger(call.inputTokens) && call.inputTokens > 0));
  assert.equal(report.continueOpenPlan.some(item => item.status === 'ok'), false);
  assert.equal(report.reason, 'VERIFIED_WORK_COMPLETE');
});

test('a later model call keeps the previous conversation prefix and appends volatile state', async () => {
  const registry = new ToolRegistry().register({
    name: 'read_source', description: 'Read a source', risk: 'read',
    inputSchema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'], additionalProperties: false },
    execute: async ({ id }) => ({ id, text: 'source-' + id + '-' + 'x'.repeat(200) })
  });
  const seen = [];
  let turn = 0;
  const result = await runAgent({
    runId: 'prefix-stable-run',
    goal: 'Read one source and answer',
    registry, authorizeTool: allow, answerPolicy, missionMemory: true,
    model: {
      complete: async ({ messages, tools }) => {
        turn++;
        seen.push({ messages, tools });
        if (turn === 1) return { kind: 'tool_calls', calls: [{ id: 'read-1', name: 'read_source', arguments: { id: 1 } }] };
        return { kind: 'final', text: 'Read the source.' };
      }
    },
    policy: runPolicy({ maxSteps: 4, maxToolCalls: 4 })
  });
  assert.equal(result.status, 'completed');
  assert.equal(seen.length, 2);
  const durable = messages => messages.filter(message =>
    !(message.role === 'system' && /^(?:MISSION INTELLIGENCE|CURRENT DECISION VIEW|CURRENT PLAN STATE|NYANINJA OPERATIONAL SELF-MODEL|CURRENT RUNTIME TOOL MAP|CURRENT MISSION READINESS)/.test(String(message.content ?? ''))));
  const firstDurable = JSON.stringify(durable(seen[0].messages));
  const secondDurable = JSON.stringify(durable(seen[1].messages));
  assert.equal(secondDurable.startsWith(firstDurable.slice(0, -1)), true, 'durable conversation stays an append-only prefix');
  assert.equal(seen[1].messages.filter(message => String(message.content ?? '').startsWith('NYANINJA OPERATIONAL SELF-MODEL')).length, 1, 'only the latest self-model is sent');
  const selfModelIndex = seen[1].messages.findLastIndex(message =>
    message.role === 'system' && String(message.content).startsWith('NYANINJA OPERATIONAL SELF-MODEL'));
  assert.ok(selfModelIndex > seen[1].messages.findLastIndex(message => message.role === 'tool'), 'the current self-model stays after the conversation');
  const receipt = result.receipts.find(item => item.kind === 'model' && item.name === 'complete' && item.input?.step === 2);
  assert.ok(Number.isSafeInteger(receipt.output.telemetry.prefixSharedChars));
  assert.ok(receipt.output.telemetry.prefixStableShare > 0);
});

test('verified work with a mandatory open plan step continues instead of ending the mission', async () => {
  const registry = new ToolRegistry().register({
    name: 'laboratory_verify', description: 'Independent verification', risk: 'read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => ({ verification: { independent: true, status: 'passed' } })
  });
  let modelCalls = 0;
  const result = await runAgent({
    runId: 'verified-mandatory-open-continue',
    goal: 'Verify the repair',
    registry, authorizeTool: allow, answerPolicy, missionMemory: true,
    policy: runPolicy({ maxSteps: 8, maxToolCalls: 8, maxOpenPlanContinuations: 6 }),
    model: {
      complete: async () => {
        modelCalls++;
        if (modelCalls === 1) {
          return { kind: 'tool_calls', calls: [
            { id: 'plan-1', name: 'update_plan', arguments: { plan: [
              { title: 'Independent verification', status: 'done' },
              { title: 'Repair the checkout', status: 'pending' }
            ] } },
            { id: 'verify-1', name: 'laboratory_verify', arguments: {} }
          ] };
        }
        if (modelCalls === 2) {
          return { kind: 'final', text: 'Laboratory verification passed, but the checkout repair is still open.' };
        }
        if (modelCalls === 3) {
          return { kind: 'tool_calls', calls: [
            { id: 'plan-2', name: 'update_plan', arguments: { plan: [
              { title: 'Independent verification', status: 'done' },
              { title: 'Repair the checkout', status: 'blocked', note: 'Checkout repair is still outstanding after the verification receipt.' }
            ] } }
          ] };
        }
        return { kind: 'final', text: 'Checkout repair remains blocked after the verified laboratory sub-goal.' };
      }
    }
  });
  assert.ok(modelCalls >= 3);
  assert.equal(result.receipts.filter(receipt => receipt.name === 'continue_open_plan' && receipt.status === 'ok').length >= 1, true);
  assert.notEqual(result.reason, 'VERIFIED_WORK_COMPLETE');
  assert.match(String(result.answer ?? ''), /checkout/i);
});

test('verified mandatory work does not buy another call for an optional open plan step', async () => {
  const registry = new ToolRegistry().register({
    name: 'laboratory_verify', description: 'Independent verification', risk: 'read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => ({ verification: { independent: true, status: 'passed' } })
  });
  let modelCalls = 0;
  const result = await runAgent({
    runId: 'verified-open-plan-stop',
    goal: 'Verify the repair',
    registry, authorizeTool: allow, answerPolicy, missionMemory: true,
    policy: runPolicy({ maxSteps: 8, maxToolCalls: 8, maxOpenPlanContinuations: 6 }),
    model: {
      complete: async () => {
        modelCalls++;
        if (modelCalls === 1) {
          return { kind: 'tool_calls', calls: [
            { id: 'plan-1', name: 'update_plan', arguments: { plan: [
              { title: 'Independent verification', status: 'done' },
              { title: 'Next improvement', status: 'pending', optional: true }
            ] } },
            { id: 'verify-1', name: 'laboratory_verify', arguments: {} }
          ] };
        }
        return { kind: 'final', text: 'Independent verification passed. Next improvement can wait.' };
      }
    }
  });
  assert.equal(modelCalls, 2);
  assert.equal(result.status, 'completed_with_caveat');
  assert.equal(result.reason, 'VERIFIED_WORK_COMPLETE');
  assert.match(result.answer, /Independent verification passed/);
  assert.match(result.answer, /Next improvement/);
  assert.equal(result.receipts.filter(receipt => receipt.name === 'continue_open_plan' && receipt.status === 'ok').length, 0);
});
