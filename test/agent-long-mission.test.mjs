import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import {
  MISSION_LIMITS, applyPlanUpdate, contextChars, createMissionMemory, missionBrief, openSteps, receiptDigest, remainingPlanText
} from '../src/core/mission-memory.mjs';

const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
const allow = async () => ({ allowed: true });
const plan = (...steps) => ({ name: 'update_plan', arguments: { plan: steps.map(([title, status]) => ({ title, status })) } });
const calls = (step, ...list) => ({ kind: 'tool_calls', calls: list.map((call, index) => ({ id: 's' + step + '-' + index, ...call })) });

function registry({ failing = false, payloadChars = 200 } = {}) {
  let reads = 0;
  const reg = new ToolRegistry().register({
    name: 'read_source', description: 'Read a source', risk: 'read', concurrency: 'parallel',
    inputSchema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'], additionalProperties: false },
    execute: async ({ id }) => { reads++; if (failing) throw new Error('SOURCE_READ_FAILED'); return { id, text: 'x'.repeat(payloadChars) }; }
  });
  return { reg, reads: () => reads };
}

test('working memory: plan updates are validated, bounded and only cite receipts that exist', () => {
  let memory = createMissionMemory({ goal: 'Research Godot 4.5' });
  const tooMany = Array.from({ length: 40 }, (_, index) => ({ title: 'Step ' + index, status: index < 2 ? 'in_progress' : 'pending' }));
  let result = applyPlanUpdate(memory, { plan: tooMany, findings: [{ text: 'Physics 30% faster', receipts: ['r3', 'r999'] }], nextStep: 'Read release notes' }, { knownReceiptIds: new Set(['r3']) });
  memory = result.memory;
  assert.equal(memory.plan.length, MISSION_LIMITS.planSteps);
  assert.equal(memory.plan.filter(step => step.status === 'in_progress').length, 1, 'only one step stays in progress');
  assert.deepEqual(memory.findings, [{ text: 'Physics 30% faster', receipts: ['r3'] }]);
  assert.deepEqual(result.corrections.sort(), ['ONLY_ONE_STEP_IN_PROGRESS', 'UNKNOWN_RECEIPT_REFERENCES_DROPPED']);
  for (let index = 0; index < 5; index++) memory = applyPlanUpdate(memory, { findings: Array.from({ length: 10 }, (_, n) => ({ text: 'Finding ' + index + '-' + n })) }).memory;
  assert.equal(memory.findings.length, MISSION_LIMITS.findings, 'oldest findings drop beyond the cap');
  assert.equal(memory.findings.at(-1).text, 'Finding 4-9');
  memory = applyPlanUpdate(memory, { goal: 'A different mission' }).memory;
  assert.deepEqual([memory.goal, memory.plan.length, memory.findings.length], ['A different mission', 0, 0]);
  assert.equal(remainingPlanText(applyPlanUpdate(memory, { plan: [{ title: 'Write report', status: 'pending' }, { title: 'Done', status: 'done' }] }).memory),
    '\n\nÅterstående plan (arbetet är sparat i samma uppdrag och kan återupptas):\n- Write report');
});

test('update_plan is offered only to long missions, costs no tool budget and is journaled', async () => {
  const { reg } = registry();
  const seenTools = [];
  const events = [];
  let turn = 0;
  const model = { complete: async ({ tools }) => {
    seenTools.push(tools.map(tool => tool.name));
    turn++;
    if (turn === 1) return calls(1, plan(['Read source', 'in_progress'], ['Answer', 'pending']));
    if (turn === 2) return calls(2, { name: 'read_source', arguments: { id: 1 } });
    if (turn === 3) return calls(3, { name: 'update_plan', arguments: { plan: [{ title: 'Read source', status: 'done' }, { title: 'Answer', status: 'done' }], findings: [{ text: 'Source 1 read', receipts: ['r4'] }] } });
    return { kind: 'final', text: 'Done.' };
  } };
  const result = await runAgent({ runId: 'plan-tool', goal: 'Read one source', model, registry: reg, authorizeTool: allow, answerPolicy,
    missionMemory: true, policy: runPolicy({ maxToolCalls: 1 }), onEvent: event => events.push(event) });
  assert.equal(result.status, 'completed', 'two plan updates did not consume the single tool call');
  assert.ok(seenTools[0].includes('update_plan'));
  assert.equal(result.mission.plan.every(step => step.status === 'done'), true);
  assert.equal(result.receipts.filter(receipt => receipt.kind === 'mission' && receipt.name === 'update_plan').length, 2);
  assert.ok(events.some(event => event.type === 'agent.plan_updated' && event.openSteps === 2));
  assert.equal(await result.journal.verify(), true);

  const plain = await runAgent({ runId: 'no-plan-tool', goal: 'x', model: { complete: async ({ tools }) => { assert.ok(!tools.some(tool => tool.name === 'update_plan')); return { kind: 'final', text: 'ok' }; } },
    registry: reg, authorizeTool: allow, answerPolicy });
  assert.equal(plain.status, 'completed');
});

test('the agent cannot quit early while its plan has open steps', async () => {
  const { reg } = registry();
  const transcript = [];
  let turn = 0;
  const model = { complete: async ({ messages }) => {
    turn++;
    transcript.push(messages.map(message => message?.content ?? '').join('\n'));
    if (turn === 1) return calls(1, plan(['Read A', 'in_progress'], ['Read B', 'pending'], ['Compare', 'pending']));
    if (turn === 2) return { kind: 'final', text: 'I think I am done.' };
    if (turn === 3) return calls(3, { name: 'read_source', arguments: { id: 1 } }, { name: 'read_source', arguments: { id: 2 } },
      plan(['Read A', 'done'], ['Read B', 'done'], ['Compare', 'in_progress']));
    return { kind: 'final', text: 'Compared A and B.' };
  } };
  const result = await runAgent({ runId: 'no-early-quit', goal: 'Compare A and B', model, registry: reg, authorizeTool: allow, answerPolicy, missionMemory: true });
  assert.equal(result.status, 'completed_with_caveat');
  assert.match(transcript[2], /NOT FINISHED: your plan still has 3 open step\(s\)/);
  assert.match(result.answer, /^Compared A and B\.[\s\S]*Återstående plan[\s\S]*- Compare \(pågår\)$/, 'after the continuation limit the open work is stated, not hidden');
  assert.equal(result.receipts.filter(receipt => receipt.name === 'continue_open_plan' && receipt.status === 'ok').length, 2,
    'progress still continues the plan, but a repeated identical final stops instead of spending more calls');
  assert.equal(result.progress.modelCalls, 5);
  assert.equal(result.progress.openPlanSteps, 1);
  assert.ok(result.receipts.some(receipt => receipt.name === 'mission.intelligence'),
    'each model step receives a runtime intelligence snapshot');
});

test('an owner continuation resumes the saved checkpoint instead of starting over', async () => {
  const { reg, reads } = registry();
  const rows = new Map();
  const checkpointStore = {
    async get({ runId }) { return rows.has(runId) ? structuredClone(rows.get(runId)) : null; },
    async save({ runId, expectedVersion = 0, checkpoint }) {
      const prior = rows.get(runId), version = prior?.version ?? 0;
      if (version !== expectedVersion) return { saved: false, reason: 'AGENT_CHECKPOINT_VERSION_CONFLICT', version };
      rows.set(runId, { version: version + 1, checkpoint: structuredClone(checkpoint), integrity: 'digest_checked' });
      return { saved: true, version: version + 1 };
    },
    async clear({ runId, expectedVersion }) {
      const prior = rows.get(runId);
      if (!prior || (expectedVersion !== undefined && prior.version !== expectedVersion)) return { cleared: false };
      rows.delete(runId);
      return { cleared: true };
    }
  };
  let turn = 0;
  const first = await runAgent({
    runId: 'resume-open-plan', goal: 'Compare A and B', model: { complete: async () => {
      turn++;
      if (turn === 1) return calls(1, plan(['Read A', 'in_progress'], ['Compare', 'pending']));
      return { kind: 'final', text: 'Partial comparison.' };
    } },
    registry: reg, authorizeTool: allow, answerPolicy, missionMemory: true, checkpointStore
  });
  assert.equal(first.status, 'completed_with_caveat');
  assert.equal(first.progress.modelCalls, 3);
  assert.equal(rows.has('resume-open-plan'), true);

  const resumedGoals = [];
  const second = await runAgent({
    runId: 'resume-open-plan', goal: 'Compare A and B', resumeNote: 'OWNER ASKED TO CONTINUE the same Mission.',
    model: { complete: async ({ messages }) => {
      resumedGoals.push(messages.some(message => String(message.content ?? '').includes('OWNER ASKED TO CONTINUE')));
      if (reads() === 0) return calls(2, { name: 'read_source', arguments: { id: 1 } },
        plan(['Read A', 'done'], ['Compare', 'done']));
      return { kind: 'final', text: 'A and B were compared from the saved plan.' };
    } },
    registry: reg, authorizeTool: allow, answerPolicy, missionMemory: true, checkpointStore
  });
  assert.equal(second.status, 'completed');
  assert.equal(second.answer, 'A and B were compared from the saved plan.');
  assert.equal(reads(), 1, 'resume continues from the saved plan instead of redoing the first observation');
  assert.ok(resumedGoals.every(Boolean));
  assert.equal(rows.has('resume-open-plan'), false);
});

test('an owner continuation gets a fresh bounded attempt without losing the saved plan', async () => {
  const { reg, reads } = registry();
  const rows = new Map();
  const checkpointStore = {
    async get({ runId }) { return rows.has(runId) ? structuredClone(rows.get(runId)) : null; },
    async save({ runId, expectedVersion = 0, checkpoint }) {
      const prior = rows.get(runId), version = prior?.version ?? 0;
      if (version !== expectedVersion) return { saved: false, reason: 'AGENT_CHECKPOINT_VERSION_CONFLICT', version };
      rows.set(runId, { version: version + 1, checkpoint: structuredClone(checkpoint), integrity: 'digest_checked' });
      return { saved: true, version: version + 1 };
    },
    async clear({ runId, expectedVersion }) {
      const prior = rows.get(runId);
      if (!prior || (expectedVersion !== undefined && prior.version !== expectedVersion)) return { cleared: false };
      rows.delete(runId);
      return { cleared: true };
    }
  };
  const first = await runAgent({
    runId: 'resume-budget', goal: 'Compare A and B', model: { complete: async () => {
      if (reads() === 0 && !rows.has('resume-budget')) return calls(1, plan(['Read A', 'in_progress'], ['Compare', 'pending']));
      return { kind: 'final', text: 'Partial comparison.' };
    } },
    registry: reg, authorizeTool: allow, answerPolicy, missionMemory: true, checkpointStore,
    policy: runPolicy({ maxSteps: 3, maxToolCalls: 4, maxOpenPlanContinuations: 1 })
  });
  assert.equal(first.status, 'completed_with_caveat');
  assert.equal(rows.get('resume-budget').checkpoint.nextStep > 3, true);

  const second = await runAgent({
    runId: 'resume-budget', goal: 'Compare A and B', resumeNote: 'OWNER ASKED TO CONTINUE the same Mission.',
    model: { complete: async ({ tools }) => {
      assert.ok(tools.some(tool => tool.name === 'read_source'), 'continuation keeps tools after the previous turn exhausted its step budget');
      if (reads() === 0) return calls(2, { name: 'read_source', arguments: { id: 1 } },
        plan(['Read A', 'done'], ['Compare', 'done']));
      return { kind: 'final', text: 'A and B were compared after the saved plan resumed.' };
    } },
    registry: reg, authorizeTool: allow, answerPolicy, missionMemory: true, checkpointStore,
    policy: runPolicy({ maxSteps: 3, maxToolCalls: 4, maxOpenPlanContinuations: 1 })
  });
  assert.equal(second.status, 'completed');
  assert.equal(reads(), 1);
  assert.equal(second.progress.openPlanSteps, 0);
});

test('rewriting an unchanged plan without new tool evidence cannot evade the continuation guard', async () => {
  const { reg } = registry();
  let turn = 0;
  const model = { complete: async () => {
    turn++;
    if (turn === 1) return calls(1, plan(['Read source', 'in_progress']));
    if (turn % 2 === 0) return { kind: 'final', text: 'Still working.' };
    return calls(turn, plan(['Read source', 'in_progress']));
  } };
  const result = await runAgent({ runId: 'plan-rewrite-stall', goal: 'Read source',
    model, registry: reg, authorizeTool: allow, answerPolicy, missionMemory: true,
    policy: runPolicy({ maxSteps: 20, maxToolCalls: 20, maxOpenPlanContinuations: 2 }) });
  assert.equal(result.status, 'completed_with_caveat');
  assert.match(result.answer, /Återstående plan/);
  assert.equal(result.receipts.filter(receipt => receipt.name === 'continue_open_plan' && receipt.status === 'ok').length, 1);
  assert.ok(turn < 10, 'the agent does not loop on identical plan rewrites');
});

test('open plans continue beyond the former two-continuation cap when verified tool progress advances', async () => {
  const { reg, reads } = registry();
  let turn = 0;
  const model = { complete: async () => {
    turn++;
    if (turn === 1) return calls(1, plan(['Read A', 'in_progress'], ['Read B', 'pending'], ['Read C', 'pending']));
    if (turn === 2 || turn === 4 || turn === 6) return { kind: 'final', text: 'Not finished yet.' };
    if (turn === 3) return calls(3, { name: 'read_source', arguments: { id: 1 } },
      plan(['Read A', 'done'], ['Read B', 'in_progress'], ['Read C', 'pending']));
    if (turn === 5) return calls(5, { name: 'read_source', arguments: { id: 2 } },
      plan(['Read A', 'done'], ['Read B', 'done'], ['Read C', 'in_progress']));
    if (turn === 7) return calls(7, { name: 'read_source', arguments: { id: 3 } },
      plan(['Read A', 'done'], ['Read B', 'done'], ['Read C', 'done']));
    return { kind: 'final', text: 'All three sources were read and compared.' };
  } };
  const result = await runAgent({ runId: 'progressive-continuation', goal: 'Read and compare three sources',
    model, registry: reg, authorizeTool: allow, answerPolicy, missionMemory: true,
    policy: runPolicy({ maxSteps: 20, maxToolCalls: 20 }) });
  assert.equal(result.status, 'completed');
  assert.equal(result.answer, 'All three sources were read and compared.');
  assert.equal(reads(), 3);
  assert.equal(result.receipts.filter(receipt => receipt.name === 'continue_open_plan').length, 3,
    'each continuation is allowed because new successful tool evidence advanced the mission');
  assert.equal(openSteps(result.mission).length, 0);
});

test('stalled missions are told to change approach, then must answer instead of looping', async () => {
  const { reg, reads } = registry({ failing: true });
  const seen = [];
  let turn = 0;
  const model = { complete: async ({ messages, tools }) => {
    turn++;
    seen.push({ tools: tools.length, last: messages.filter(message => message.role === 'system').map(message => message.content).join('\n') });
    if (turn === 1) return calls(1, plan(['Get data', 'in_progress']));
    if (tools.length === 0) return { kind: 'final', text: 'Blocked: every source failed.' };
    return calls(turn, { name: 'read_source', arguments: { id: 1 } });
  } };
  const result = await runAgent({ runId: 'stall', goal: 'Get data', model, registry: reg, authorizeTool: allow, answerPolicy, missionMemory: true, policy: runPolicy({ maxSteps: 20, maxToolCalls: 20 }) });
  assert.equal(result.status, 'completed_with_caveat');
  assert.match(result.answer, /^Blocked: every source failed\./);
  assert.ok(seen.some(entry => /STALL RECOVERY ENVELOPE/.test(entry.last) && /"stalled_steps":3/.test(entry.last)), 'a change-approach notice was given');
  const stopIndex = seen.findIndex(entry => entry.tools === 0);
  assert.ok(stopIndex > 0 && /STOP: 6 identical no-observation steps/.test(seen[stopIndex].last));
  assert.ok(reads() >= 1, 'the identical failing read executed at least once');
  assert.ok(result.receipts.some(receipt => receipt.name === 'stall_notice'));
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
    if (turn === 6) return calls(6, { name: 'update_plan', arguments: { plan: [{ title: 'Read 12 sources', status: 'done' }, { title: 'Summarise', status: 'done' }], findings: [{ text: 'All 12 read' }] } });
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
  const carried = afterRebase.filter(message => message.role !== 'system' || !/^(?:MISSION INTELLIGENCE|CURRENT DECISION VIEW|CURRENT PLAN STATE|NYANINJA OPERATIONAL SELF-MODEL|CURRENT RUNTIME TOOL MAP)/.test(message.content));
  assert.equal(carried[carried.length - 1 - 3].role, 'assistant', 'the last step keeps its assistant tool-call message');
  assert.deepEqual(carried.slice(-3).map(message => message.role), ['tool', 'tool', 'tool']);
  assert.ok(carried.slice(-3).every(message => message.content.length <= 6000 + 20), 'carried tool results are bounded');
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
        findings: [{ text: 'Phase ' + phase + ' complete' }]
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
    seen.push(messages.filter(message => message.role === 'system').map(message => message.content).join('\n'));
    if (turn === 1) return calls(1, plan(['Get data', 'in_progress']));
    if (tools.length === 0) return { kind: 'final', text: 'Stopped: nothing new to learn.' };
    return calls(turn, { name: 'read_source', arguments: { id: 7 } });
  } };
  const result = await runAgent({ runId: 'reread', goal: 'Get data', model, registry: reg, authorizeTool: allow, answerPolicy, missionMemory: true, policy: runPolicy({ maxSteps: 20, maxToolCalls: 20 }) });
  assert.equal(result.status, 'completed_with_caveat');
  assert.ok(seen.some(text => /STALL RECOVERY ENVELOPE/.test(text) && /"code":"STALL_NO_PROGRESS"/.test(text)), 'the agent is told it is repeating itself');
  assert.ok(result.receipts.some(receipt => receipt.name === 'stall_notice' && /Repeated without effect|already seen/.test(receipt.output?.detail ?? '')), 'the journal records why');
});

test('failed checks and changing plan labels cannot buy additional continuations', async () => {
  const reg = new ToolRegistry().register({ name: 'check', description: 'Check the project', risk: 'read',
    idempotency: 'per_call', execute: async () => ({ exitCode: 1 }) });
  const result = await runAgent({
    runId: 'stalled-checks', goal: 'Verify the project', registry: reg, authorizeTool: allow, answerPolicy,
    missionMemory: true, policy: runPolicy({ maxSteps: 15, maxOpenPlanContinuations: 2 }),
    model: { complete: async ({ step }) => step % 2 === 0
      ? { kind: 'final', text: 'Still failing.' }
      : calls(step, plan(['Try ' + step, 'in_progress']), { name: 'check', arguments: {} }) }
  });
  assert.equal(result.receipts.filter(r => r.name === 'continue_open_plan' && r.status === 'ok').length, 1);
  assert.equal(result.receipts.filter(r => r.kind === 'model').length, 4);
  assert.match(result.answer, /Återstående plan/);
});

test('a blocked browser write lets the honest partial answer finish instead of burning more plan continuations', async () => {
  const registry = new ToolRegistry().register({
    name: 'browser_act', description: 'Act in the browser', risk: 'write',
    inputSchema: { type: 'object', properties: { type: { type: 'string' } }, required: ['type'], additionalProperties: false },
    execute: async () => ({ status: 'ok' })
  });
  let turn = 0;
  const model = { complete: async () => {
    turn++;
    if (turn === 1) return calls(1, plan(['Open issues', 'in_progress'], ['Read pricing', 'pending']));
    if (turn === 2) return calls(2, { name: 'browser_act', arguments: { type: 'click' } });
    return { kind: 'final', text: 'The click was blocked, so the remaining pages were not opened.' };
  } };
  const result = await runAgent({
    runId: 'blocked-browser-stop', goal: 'Open issues and pricing', model, registry,
    authorizeTool: async ({ tool }) => tool.name === 'browser_act' ? { allowed: false, reason: 'BROWSER_APPROVAL_GATE_FAILED' } : { allowed: true },
    answerPolicy, missionMemory: true, policy: runPolicy({ maxSteps: 8, maxToolCalls: 8 })
  });
  assert.equal(result.status, 'completed_with_caveat');
  assert.match(result.answer, /^The click was blocked, so the remaining pages were not opened\./);
  assert.match(result.answer, /Återstående plan/);
  assert.equal(result.receipts.filter(receipt => receipt.name === 'continue_open_plan').length, 0);
});
