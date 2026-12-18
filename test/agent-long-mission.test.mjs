import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import {
  MISSION_LIMITS, applyPlanUpdate, contextChars, createMissionMemory, missionBrief, openSteps, receiptDigest, remainingPlanText, worldModelText
} from '../src/core/mission-memory.mjs';

const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
const allow = async () => ({ allowed: true });
const plan = (...steps) => ({ name: 'update_plan', arguments: { plan: steps.map(([title, status]) => ({ title, status })) } });
const calls = (step, ...list) => ({ kind: 'tool_calls', calls: list.map((call, index) => ({ id: 's' + step + '-' + index, ...call })) });
const toolReceipt = (messages, name) => {
  const message = [...messages].reverse().find(item => item?.role === 'tool' && item.name === name);
  return String(message?.content ?? '').match(/"receipt":"(r[0-9]+)"/)?.[1] ?? '';
};

function registry({ failing = false, payloadChars = 200 } = {}) {
  let reads = 0;
  const reg = new ToolRegistry().register({
    name: 'read_source', description: 'Read a source', risk: 'read', concurrency: 'parallel',
    inputSchema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'], additionalProperties: false },
    execute: async ({ id }) => { reads++; if (failing) throw new Error('SOURCE_UNAVAILABLE'); return { id, text: 'x'.repeat(payloadChars) }; }
  });
  return { reg, reads: () => reads };
}

test('adaptive replanning preserves step identity across reorder and allocates new IDs monotonically', () => {
  let memory = createMissionMemory({ goal: 'Build and verify a browser task' });
  memory = applyPlanUpdate(memory, { plan: [
    { title: 'Inspect the target site', status: 'done' },
    { title: 'Implement the change', status: 'in_progress' },
    { title: 'Verify the result', status: 'pending' }
  ] }).memory;
  const originalIds = Object.fromEntries(memory.plan.map(step => [step.title, step.id]));

  memory = applyPlanUpdate(memory, { plan: [
    { title: 'Verify the result', status: 'in_progress', note: 'New evidence changed the next priority' },
    { title: 'Inspect the target site', status: 'done' },
    { title: 'Implement the change', status: 'pending' },
    { title: 'Run an adversarial check', status: 'pending' }
  ] }).memory;

  assert.equal(memory.plan.find(step => step.title === 'Inspect the target site').id, originalIds['Inspect the target site']);
  assert.equal(memory.plan.find(step => step.title === 'Implement the change').id, originalIds['Implement the change']);
  assert.equal(memory.plan.find(step => step.title === 'Verify the result').id, originalIds['Verify the result']);
  assert.equal(memory.plan.find(step => step.title === 'Run an adversarial check').id, 4);
  assert.equal(new Set(memory.plan.map(step => step.id)).size, memory.plan.length);

  memory = applyPlanUpdate(memory, { goal: 'A new unrelated mission', plan: [
    { title: 'Start fresh', status: 'in_progress' }
  ] }).memory;
  assert.equal(memory.plan[0].id, 1, 'a new goal starts a new plan identity space');
});

test('working memory: plan updates are validated, bounded and only cite receipts that exist', () => {
  let memory = createMissionMemory({ goal: 'Research Godot 4.5' });
  const tooMany = Array.from({ length: 40 }, (_, index) => ({ title: 'Step ' + index, status: index < 2 ? 'in_progress' : 'pending' }));
  let result = applyPlanUpdate(memory, { plan: tooMany, findings: [{ text: 'Physics 30% faster', receipts: ['r3', 'r999'] }], nextStep: 'Read release notes' }, { knownReceiptIds: new Set(['r3']) });
  memory = result.memory;
  assert.equal(memory.plan.length, MISSION_LIMITS.planSteps);
  assert.equal(memory.plan.filter(step => step.status === 'in_progress').length, 1, 'only one step stays in progress');
  assert.deepEqual(memory.findings, [{ text: 'Physics 30% faster', receipts: ['r3'] }]);
  assert.deepEqual(result.corrections.sort(), ['ONLY_ONE_STEP_IN_PROGRESS', 'UNKNOWN_RECEIPT_REFERENCES_DROPPED']);
  const unsupported = applyPlanUpdate(memory, { findings: [{ text: 'Uncited model claim' }] }, { knownReceiptIds: new Set(['r3']) });
  assert.equal(unsupported.memory.findings.length, 1, 'uncited claims are not persisted');
  assert.ok(unsupported.corrections.includes('UNSUPPORTED_FINDING_DROPPED'));
  for (let index = 0; index < 5; index++) memory = applyPlanUpdate(memory, {
    findings: Array.from({ length: 10 }, (_, n) => ({ text: 'Finding ' + index + '-' + n, receipts: ['r3'] }))
  }, { knownReceiptIds: new Set(['r3']) }).memory;
  assert.equal(memory.findings.length, MISSION_LIMITS.findings, 'oldest findings drop beyond the cap');
  assert.equal(memory.findings.at(-1).text, 'Finding 4-9');
  assert.ok(memory.findings.every(finding => finding.receipts.length > 0), 'every retained finding has successful receipt references');
  memory = applyPlanUpdate(memory, { goal: 'A different mission' }).memory;
  assert.deepEqual([memory.goal, memory.plan.length, memory.findings.length], ['A different mission', 0, 0]);
  assert.equal(remainingPlanText(applyPlanUpdate(memory, { plan: [{ title: 'Write report', status: 'pending' }, { title: 'Done', status: 'done' }] }).memory),
    '\n\nÅterstående plan (skriv "fortsätt" så tar jag vid här):\n- Write report');
});

test('mission world model separates observations, hypotheses and unknowns', () => {
  let memory = createMissionMemory({ goal: 'Inspect an unfamiliar application' });
  const result = applyPlanUpdate(memory, {
    observations: [
      { text: 'The application exposes a health endpoint', receipts: ['r3'] },
      { text: 'A guessed fact with no receipt', receipts: ['r999'] }
    ],
    hypotheses: [
      { text: 'The health endpoint may reflect the full application state', receipts: ['r3'] },
      { text: 'Uncited speculation', receipts: [] }
    ],
    unknowns: ['Whether the health endpoint checks downstream dependencies', 'Whether authentication is required']
  }, { knownReceiptIds: new Set(['r3']) });
  memory = result.memory;
  assert.deepEqual(memory.worldModel.observations, [{ text: 'The application exposes a health endpoint', receipts: ['r3'] }]);
  assert.deepEqual(memory.worldModel.hypotheses, [{ text: 'The health endpoint may reflect the full application state', receipts: ['r3'] }]);
  assert.equal(memory.worldModel.unknowns.length, 2);
  assert.ok(result.corrections.includes('WORLD_UNSUPPORTED_OBSERVATION_DROPPED'));
  assert.ok(result.corrections.includes('WORLD_UNSUPPORTED_HYPOTHESIS_DROPPED'));
  const summary = worldModelText(memory);
  assert.match(summary, /tool-reported, not independently verified/);
  assert.match(summary, /HYPOTHESIS \(unverified\)/);
  assert.match(summary, /Open uncertainties/);
  assert.doesNotMatch(summary, /Uncited speculation/);

  const revised = applyPlanUpdate(memory, { hypotheses: [], unknowns: ['Only one unresolved question remains'] }).memory;
  assert.equal(revised.worldModel.hypotheses.length, 0, 'resolved hypotheses can be removed');
  assert.deepEqual(revised.worldModel.unknowns, ['Only one unresolved question remains']);
  const fresh = applyPlanUpdate(revised, { goal: 'A separate task' }).memory;
  assert.deepEqual(fresh.worldModel, { observations: [], hypotheses: [], unknowns: [] });
});

test('update_plan is offered only to long missions, costs no tool budget and is journaled', async () => {
  const { reg } = registry();
  const seenTools = [];
  const events = [];
  let turn = 0;
  const model = { complete: async ({ tools, messages }) => {
    seenTools.push(tools.map(tool => tool.name));
    turn++;
    if (turn === 1) return calls(1, plan(['Read source', 'in_progress'], ['Answer', 'pending']));
    if (turn === 2) return calls(2, { name: 'read_source', arguments: { id: 1 } });
    if (turn === 3) return calls(3, { name: 'update_plan', arguments: { plan: [{ title: 'Read source', status: 'done' }, { title: 'Answer', status: 'done' }], findings: [{ text: 'Source 1 read', receipts: [toolReceipt(messages, 'read_source')] }], observations: [{ text: 'The source reader returned source 1 successfully', receipts: [toolReceipt(messages, 'read_source')] }], hypotheses: [{ text: 'The source may contain the answer needed for the task', receipts: [toolReceipt(messages, 'read_source')] }], unknowns: ['Whether the source fully answers the task'] } });
    return { kind: 'final', text: 'Done.' };
  } };
  const result = await runAgent({ runId: 'plan-tool', goal: 'Read one source', model, registry: reg, authorizeTool: allow, answerPolicy,
    missionMemory: true, policy: runPolicy({ maxToolCalls: 1 }), onEvent: event => events.push(event) });
  assert.equal(result.status, 'completed', 'two plan updates did not consume the single tool call');
  assert.ok(seenTools[0].includes('update_plan'));
  assert.equal(result.mission.plan.every(step => step.status === 'done'), true);
  assert.equal(result.mission.worldModel.observations.length, 1);
  assert.equal(result.mission.worldModel.hypotheses.length, 1);
  assert.equal(result.mission.worldModel.unknowns[0], 'Whether the source fully answers the task');
  const worldReceipt = result.receipts.find(receipt => receipt.kind === 'mission' && receipt.name === 'update_plan' && receipt.output?.worldModel);
  assert.equal(worldReceipt.output.worldModel.observations.length, 1, 'world model state is included in the hash-chained mission receipt');
  assert.equal(result.receipts.filter(receipt => receipt.kind === 'mission' && receipt.name === 'update_plan').length, 2);
  assert.ok(events.some(event => event.type === 'agent.plan_updated' && event.openSteps === 2));
  assert.equal(await result.journal.verify(), true);

  const plain = await runAgent({ runId: 'no-plan-tool', goal: 'x', model: { complete: async ({ tools }) => { assert.ok(!tools.some(tool => tool.name === 'update_plan')); return { kind: 'final', text: 'ok' }; } },
    registry: reg, authorizeTool: allow, answerPolicy });
  assert.equal(plain.status, 'completed');
});

test('failed tool receipts cannot be promoted into persistent mission findings', async () => {
  const { reg } = registry({ failing: true });
  let turn = 0;
  const model = { complete: async ({ messages }) => {
    turn++;
    if (turn === 1) return calls(1, plan(['Read unavailable source', 'in_progress'], ['Report', 'pending']));
    if (turn === 2) return calls(2, { name: 'read_source', arguments: { id: 404 } });
    if (turn === 3) return calls(3, { name: 'update_plan', arguments: {
      plan: [{ title: 'Read unavailable source', status: 'blocked', note: 'Source unavailable' }, { title: 'Report', status: 'done' }],
      findings: [{ text: 'The unavailable source confirms the claim', receipts: [toolReceipt(messages, 'read_source')] }],
      observations: [{ text: 'The failed source read proves the claim', receipts: [toolReceipt(messages, 'read_source')] }],
      hypotheses: [{ text: 'The failed source read may prove the claim', receipts: [toolReceipt(messages, 'read_source')] }]
    } });
    return { kind: 'final', text: 'The source could not be read, so its contents are unknown.' };
  } };
  const result = await runAgent({ runId: 'failed-evidence', goal: 'Read a source', model, registry: reg, authorizeTool: allow,
    answerPolicy, missionMemory: true, policy: runPolicy({ maxSteps: 10, maxToolCalls: 5 }) });
  assert.equal(result.status, 'completed');
  assert.equal(result.mission.findings.length, 0, 'a failed read cannot substantiate a finding');
  assert.equal(result.mission.worldModel.observations.length, 0, 'a failed read cannot become an observation');
  assert.equal(result.mission.worldModel.hypotheses.length, 0, 'a failed read cannot substantiate a hypothesis');
  const updateReceipt = result.receipts.find(receipt => receipt.kind === 'mission' && receipt.name === 'update_plan' && receipt.output?.corrections?.includes('UNSUPPORTED_FINDING_DROPPED'));
  assert.ok(updateReceipt, 'the journal records why the unsupported finding was dropped');
  assert.equal(await result.journal.verify(), true);
});

test('the agent cannot quit early while its plan has open steps', async () => {
  const { reg } = registry();
  const transcript = [];
  let turn = 0;
  const model = { complete: async ({ messages }) => {
    turn++;
    transcript.push(messages.at(-1)?.content ?? '');
    if (turn === 1) return calls(1, plan(['Read A', 'in_progress'], ['Read B', 'pending'], ['Compare', 'pending']));
    if (turn === 2) return { kind: 'final', text: 'I think I am done.' };
    if (turn === 3) return calls(3, { name: 'read_source', arguments: { id: 1 } }, { name: 'read_source', arguments: { id: 2 } },
      plan(['Read A', 'done'], ['Read B', 'done'], ['Compare', 'in_progress']));
    return { kind: 'final', text: 'Compared A and B.' };
  } };
  const result = await runAgent({ runId: 'no-early-quit', goal: 'Compare A and B', model, registry: reg, authorizeTool: allow, answerPolicy, missionMemory: true });
  assert.equal(result.status, 'completed');
  assert.match(transcript[2], /NOT FINISHED: your plan still has 3 open step\(s\)/);
  assert.match(result.answer, /^Compared A and B\.\n\nÅterstående plan[\s\S]*- Compare \(pågår\)$/, 'after the continuation limit the open work is stated, not hidden');
  assert.equal(result.receipts.filter(receipt => receipt.name === 'continue_open_plan').length, 2);
});

test('stalled missions are told to change approach, then must answer instead of looping', async () => {
  const { reg, reads } = registry({ failing: true });
  const seen = [];
  let turn = 0;
  const model = { complete: async ({ messages, tools }) => {
    turn++;
    seen.push({ tools: tools.length, last: messages.filter(message => message.role === 'system').at(-1)?.content ?? '' });
    if (turn === 1) return calls(1, plan(['Get data', 'in_progress']));
    if (tools.length === 0) return { kind: 'final', text: 'Blocked: every source failed.' };
    return calls(turn, { name: 'read_source', arguments: { id: turn } });
  } };
  const result = await runAgent({ runId: 'stall', goal: 'Get data', model, registry: reg, authorizeTool: allow, answerPolicy, missionMemory: true, policy: runPolicy({ maxSteps: 20, maxToolCalls: 20 }) });
  assert.equal(result.status, 'completed');
  assert.match(result.answer, /^Blocked: every source failed\./);
  assert.ok(seen.some(entry => /^STALL NOTICE: 3 steps/.test(entry.last)), 'a change-approach notice was given');
  const stopIndex = seen.findIndex(entry => entry.tools === 0);
  assert.ok(stopIndex > 0 && /^STOP: 6 steps without progress/.test(seen[stopIndex].last));
  assert.equal(reads(), 5, 'no further reads after the stop');
});

test('context rebase replaces a huge conversation with a mission brief and keeps tool pairing valid', async () => {
  const { reg } = registry({ payloadChars: 9000 });
  const snapshots = [];
  let turn = 0;
  const model = { complete: async ({ messages }) => {
    turn++;
    snapshots.push([...messages]);
    if (turn === 1) return calls(1, plan(['Read 12 sources', 'in_progress'], ['Summarise', 'pending']));
    if (turn <= 5) return calls(turn, ...[1, 2, 3].map(n => ({ name: 'read_source', arguments: { id: turn * 10 + n } })));
    if (turn === 6) return calls(6, { name: 'update_plan', arguments: { plan: [{ title: 'Read 12 sources', status: 'done' }, { title: 'Summarise', status: 'done' }], findings: [{ text: 'All 12 read', receipts: [toolReceipt(messages, 'read_source')] }] } });
    return { kind: 'final', text: 'Summary.' };
  } };
  const events = [];
  const result = await runAgent({ runId: 'rebase', goal: 'Read many sources', model, registry: reg, authorizeTool: allow, answerPolicy, missionMemory: true,
    policy: runPolicy({ maxSteps: 20, maxToolCalls: 40, maxContextChars: 40000 }), onEvent: event => events.push(event) });
  assert.equal(result.status, 'completed');
  const rebases = result.receipts.filter(receipt => receipt.kind === 'context' && receipt.name === 'rebase');
  assert.ok(rebases.length >= 1);
  assert.ok(rebases.every(receipt => receipt.output.afterChars < receipt.output.beforeChars));
  const afterRebase = snapshots.find(messages => messages.some(message => message.role === 'system' && /^MISSION BRIEF/.test(message.content)));
  const brief = afterRebase.find(message => /^MISSION BRIEF/.test(message.content)).content;
  assert.match(brief, /\[>\] 1\. Read 12 sources/);
  assert.match(brief, /r\d+ read_source ok/);
  assert.equal(afterRebase[afterRebase.length - 1 - 3].role, 'assistant', 'the last step keeps its assistant tool-call message');
  assert.deepEqual(afterRebase.slice(-3).map(message => message.role), ['tool', 'tool', 'tool']);
  assert.ok(afterRebase.slice(-3).every(message => message.content.length <= 6000 + 20), 'carried tool results are bounded');
  assert.ok(contextChars(afterRebase) < 40000);
  assert.ok(events.some(event => event.type === 'agent.context_rebased'));
  assert.equal(await result.journal.verify(), true);
});

test('the final step removes tools and asks for an honest answer', async () => {
  const { reg } = registry();
  const toolCounts = [];
  const model = { complete: async ({ tools, step }) => {
    toolCounts.push(tools.length);
    if (tools.length === 0) return { kind: 'final', text: 'Out of steps; here is what I have.' };
    return calls(step, { name: 'read_source', arguments: { id: step } });
  } };
  const result = await runAgent({ runId: 'last-step', goal: 'Keep reading', model, registry: reg, authorizeTool: allow, answerPolicy, missionMemory: true, policy: runPolicy({ maxSteps: 4, maxToolCalls: 10 }) });
  assert.equal(result.status, 'completed');
  assert.deepEqual(toolCounts, [2, 2, 2, 0]);
});

test('a 100-step mission runs end to end with parallel reads, rebases and an intact journal', async () => {
  const { reg, reads } = registry({ payloadChars: 3000 });
  let turn = 0;
  const total = 96;
  const model = { complete: async ({ messages }) => {
    turn++;
    if (turn === 1) return calls(1, plan(...Array.from({ length: 8 }, (_, index) => ['Phase ' + (index + 1), index === 0 ? 'in_progress' : 'pending'])));
    if (turn < total) {
      const phase = Math.min(8, Math.ceil(turn / 12));
      const list = [{ name: 'read_source', arguments: { id: turn * 3 } }, { name: 'read_source', arguments: { id: turn * 3 + 1 } }];
      if (turn % 12 === 0) list.push({ name: 'update_plan', arguments: {
        plan: Array.from({ length: 8 }, (_, index) => ({ title: 'Phase ' + (index + 1), status: index + 1 < phase + 1 ? 'done' : index + 1 === phase + 1 ? 'in_progress' : 'pending' })),
        findings: [{ text: 'Phase ' + phase + ' complete', receipts: [toolReceipt(messages, 'read_source')] }],
      } });
      return calls(turn, ...list);
    }
    if (turn === total) return calls(turn, { name: 'update_plan', arguments: { plan: Array.from({ length: 8 }, (_, index) => ({ title: 'Phase ' + (index + 1), status: 'done' })) } });
    assert.ok(messages.length < 200, 'the transcript stays bounded by rebases');
    return { kind: 'final', text: 'Mission complete.' };
  } };
  const result = await runAgent({ runId: 'hundred', goal: 'Long research mission', model, registry: reg, authorizeTool: allow, answerPolicy, missionMemory: true,
    policy: runPolicy({ maxSteps: 100, maxToolCalls: 300, maxRunMs: 600000, maxContextChars: 60000 }) });
  assert.equal(result.status, "completed", JSON.stringify({reason: result.reason}));
  assert.equal(result.answer, 'Mission complete.');
  assert.equal(reads(), (total - 2) * 2);
  assert.ok(result.receipts.filter(receipt => receipt.kind === 'context').length >= 3, 'the context was rebased several times');
  assert.equal(openSteps(result.mission).length, 0);
  assert.ok(result.mission.findings.length >= 7);
  assert.equal(await result.journal.verify(), true);
  assert.ok(receiptDigest(result.receipts).split('\n').length <= 60);
  assert.match(missionBrief(result.mission, result.receipts, { step: 97, maxSteps: 100, toolCalls: 188, maxToolCalls: 300, elapsedMs: 1000 }), /Progress: step 97 of 100/);
});

test('re-reading the same source is activity, not progress: the stall guard fires even though every call succeeds', async () => {
  const { reg } = registry({ payloadChars: 50 });
  const seen = [];
  let turn = 0;
  const model = { complete: async ({ messages, tools }) => {
    turn++;
    seen.push(messages.filter(message => message.role === 'system').at(-1)?.content ?? '');
    if (turn === 1) return calls(1, plan(['Get data', 'in_progress']));
    if (tools.length === 0) return { kind: 'final', text: 'Stopped: nothing new to learn.' };
    return calls(turn, { name: 'read_source', arguments: { id: 7 } });
  } };
  const result = await runAgent({ runId: 'reread', goal: 'Get data', model, registry: reg, authorizeTool: allow, answerPolicy, missionMemory: true, policy: runPolicy({ maxSteps: 20, maxToolCalls: 20 }) });
  assert.equal(result.status, 'completed');
  assert.ok(seen.some(text => /^STALL NOTICE: 3 steps in a row without progress\./.test(text)), 'the agent is told it is repeating itself');
  assert.ok(result.receipts.some(receipt => receipt.name === 'stall_notice' && /Repeated without effect|already seen/.test(receipt.output?.detail ?? '')), 'the journal records why');
});
