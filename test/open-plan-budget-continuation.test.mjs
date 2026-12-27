import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';

const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
const allow = async () => ({ allowed: true });
const plan = (...steps) => ({ name: 'update_plan', arguments: { plan: steps.map(([title, status]) => ({ title, status })) } });
const calls = (step, ...list) => ({ kind: 'tool_calls', calls: list.map((call, index) => ({ id: 's' + step + '-' + index, ...call })) });

function registry() {
  return new ToolRegistry().register({
    name: 'read_source', description: 'Read a source', risk: 'read',
    inputSchema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'], additionalProperties: false },
    execute: async ({ id }) => ({ id, text: 'source-' + id })
  });
}

test('open-plan continuation stops without another model call when remaining budget cannot cover the next call plus verification', async () => {
  let modelCalls = 0;
  const result = await runAgent({
    runId: 'open-plan-budget-reserve',
    goal: 'Repair the working set and verify independently',
    registry: registry(),
    authorizeTool: allow,
    answerPolicy,
    missionMemory: true,
    policy: runPolicy({ maxSteps: 12, maxToolCalls: 12, remainingUsd: 0.15 }),
    model: {
      complete: async () => {
        modelCalls++;
        const telemetry = { costUsd: 0.064, costSource: 'provider', inputTokens: 1000, outputTokens: 80, effectiveModel: 'grok-4.7' };
        if (modelCalls === 1) return { ...calls(1, plan(['Inspect source', 'in_progress'], ['Independent verification', 'pending'])), telemetry };
        return { kind: 'final', text: 'I will stop here.', telemetry };
      }
    }
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'OPEN_PLAN_BUDGET_RESERVED');
  assert.equal(modelCalls, 2, 'the reserved remainder is not spent on another continuation call');
  assert.match(result.answer, /Open steps:.*Inspect source/);
  assert.match(result.answer, /Independent verification/);
  assert.equal(result.receipts.filter(receipt => receipt.name === 'continue_open_plan' && receipt.status === 'ok').length, 0);
  assert.ok(result.receipts.some(receipt => receipt.name === 'continue_open_plan' && receipt.status === 'blocked' &&
    receipt.output?.reason === 'OPEN_PLAN_BUDGET_RESERVED'));
});

test('a budget pause strips unsupported completion claims without another model call', async () => {
  let modelCalls = 0;
  let validations = 0;
  const result = await runAgent({
    runId: 'open-plan-budget-answer-policy',
    goal: 'Repair the working set and verify independently',
    registry: registry(),
    authorizeTool: allow,
    answerPolicy: {
      validate: async text => {
        validations++;
        return /deployed the repair/i.test(text) ? { ok: false, violations: ['UNSUPPORTED_DEPLOY_CLAIM'] } : { ok: true };
      },
      strip: async () => 'The repair is not verified.'
    },
    missionMemory: true,
    policy: runPolicy({ maxSteps: 12, maxToolCalls: 12, remainingUsd: 0.15 }),
    model: {
      complete: async () => {
        modelCalls++;
        const telemetry = { costUsd: 0.064, costSource: 'provider', inputTokens: 1000, outputTokens: 80, effectiveModel: 'grok-4.7' };
        if (modelCalls === 1) return { ...calls(1, plan(['Inspect source', 'in_progress'], ['Independent verification', 'pending'])), telemetry };
        return { kind: 'final', text: 'I ran the tests and deployed the repair.', telemetry };
      }
    }
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'OPEN_PLAN_BUDGET_RESERVED');
  assert.equal(modelCalls, 2);
  assert.ok(validations >= 1, 'the pause answer is checked against the evidence policy');
  assert.doesNotMatch(result.answer, /deployed the repair/);
  assert.match(result.answer, /The repair is not verified/);
  assert.match(result.answer, /Independent verification: not_run/);
});

test('a repeated final with the same open plan does not buy another identical-context call', async () => {
  let modelCalls = 0;
  const seen = [];
  const result = await runAgent({
    runId: 'open-plan-same-context-stop',
    goal: 'Finish the open plan',
    registry: registry(),
    authorizeTool: allow,
    answerPolicy,
    missionMemory: true,
    policy: runPolicy({ maxSteps: 12, maxToolCalls: 12, maxOpenPlanContinuations: 6 }),
    model: {
      complete: async ({ messages }) => {
        modelCalls++;
        seen.push(messages.map(message => message?.content ?? '').join('\n'));
        if (modelCalls === 1) return calls(1, plan(['Inspect source', 'in_progress'], ['Independent verification', 'pending']));
        return { kind: 'final', text: 'Still not finished.' };
      }
    }
  });
  assert.equal(result.status, 'completed_with_caveat');
  assert.equal(result.reason, 'OPEN_PLAN_INCOMPLETE');
  assert.equal(result.receipts.filter(receipt => receipt.name === 'continue_open_plan' && receipt.status === 'ok').length, 1);
  assert.equal(modelCalls, 3, 'one continuation is allowed, then a repeated final with the same context stops');
  assert.match(seen[1], /CURRENT PLAN STATE/);
  assert.match(seen[1], /OPEN STEPS \(2\): 1\. Inspect source \[in_progress\]; 2\. Independent verification \[pending\]/);
  assert.match(seen[1], /Independent verification: not_run/);
  assert.match(result.answer, /Independent verification: not_run/);
  assert.match(result.answer, /Inspect source/);
  assert.doesNotMatch(result.answer, /\bverified\b/i);
  assert.match(result.answer, /Återstående plan/);
});
