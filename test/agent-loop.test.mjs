import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import {checkpointMessages,runAgent,memoryIdempotencyStore,runPolicy} from '../src/core/agent-loop.mjs';
import {RunJournal,memoryJournalStore,canonicalJson} from '../src/core/journal.mjs';
import {ToolRegistry,validateToolArguments} from '../src/core/tool-registry.mjs';
const answerPolicy={validate:async()=>({ok:true}),strip:async text=>text};
const allow=async()=>({allowed:true});

test('non-mission agent runs observe progress and persist the feedback state',async()=>{
 const events=[];let turn=0,savedCheckpoint=null;
 const registry=new ToolRegistry().register({
  name:'read_probe',description:'Read one stable probe value',risk:'read',
  execute:async()=>({value:'observed'})
 });
 const checkpointStore={
  async get(){return null;},
  async save({checkpoint}){savedCheckpoint=structuredClone(checkpoint);return {saved:true,version:1};},
  async clear(){return {cleared:true};}
 };
 const result=await runAgent({
  runId:'non-mission-feedback',goal:'Observe a probe without mission memory',
  registry,authorizeTool:allow,answerPolicy,checkpointStore,
  model:{complete:async()=>++turn===1
   ? {kind:'tool_calls',calls:[{id:'probe-1',name:'read_probe',arguments:{}}]}
   : {kind:'final',text:'The probe was observed.'}},
  onEvent:event=>events.push(event),policy:runPolicy({maxSteps:1})
 });
 assert.equal(result.status,'blocked');
 assert.equal(result.reason,'STEP_BUDGET');
 assert.ok(events.some(event=>event.type==='agent.progress'&&event.progressed===true),
  'the shared feedback loop observes progress even when mission memory is disabled');
 assert.ok(savedCheckpoint?.progress?.actions?.length>0,
  'progress evidence is included in the durable checkpoint');
 assert.equal(savedCheckpoint?.inertia?.schema,'nyaninja/mission-inertia/v1');
});
test('owner input pauses durably and resumes the same pending tool after the answer',async()=>{
 let toolCalls=0,answered=false;
 const idempotency=memoryIdempotencyStore();
 const registry=new ToolRegistry().register({
  name:'ask_owner',description:'Ask the owner',risk:'read',capabilities:['owner.decision'],
  execute:async()=>{toolCalls++;return answered?{status:'answered',answer:{message:'Staging'}}:{status:'awaiting_input',decision:{decisionId:'d_'+'a'.repeat(32),prompt:'Vilken miljö?',options:[{id:'staging',label:'Staging',recommended:true},{id:'prod',label:'Produktion'}]}};}
 });
 const model={complete:async()=>(!answered||toolCalls<2)
  ? {kind:'tool_calls',calls:[{id:'ask-1',name:'ask_owner',arguments:{prompt:'Vilken miljö?',options:[{label:'Staging'},{label:'Produktion'}]}}]}
  : {kind:'final',text:'Continued with Staging.'}};
 const checkpoints=new Map();
 const checkpointStore={
  async get({runId}){const row=checkpoints.get(runId);return row?structuredClone(row):null;},
  async save({runId,checkpoint}){const version=(checkpoints.get(runId)?.version??0)+1;checkpoints.set(runId,{version,checkpoint:structuredClone(checkpoint),integrity:'verified'});return {saved:true,version};},
  async clear({runId}){checkpoints.delete(runId);return {cleared:true};}
 };
 const first=await runAgent({runId:'owner-input-run',goal:'Choose an environment',model,registry,authorizeTool:allow,answerPolicy,idempotency,checkpointStore,toolCapabilities:['owner.decision']});
 assert.equal(first.status,'awaiting_input');
 assert.equal(toolCalls,1);
 answered=true;
 let sawDecision=false;
 const second=await runAgent({
  runId:'owner-input-run',goal:'Choose an environment',registry,authorizeTool:allow,answerPolicy,idempotency,checkpointStore,toolCapabilities:['owner.decision'],
  resumeNote:'OWNER DECISION: The owner answered the pending question with: "Staging".',
  model:{complete:async({messages})=>{
   sawDecision=messages.some(message=>message?.role==='system'&&/OWNER DECISION: The owner answered/.test(message.content));
   return (!answered||toolCalls<2)
    ? {kind:'tool_calls',calls:[{id:'ask-1',name:'ask_owner',arguments:{prompt:'Vilken miljö?',options:[{label:'Staging'},{label:'Produktion'}]}}]}
    : {kind:'final',text:'Continued with Staging.'};
  }}
 });
 assert.equal(sawDecision,true);
 assert.equal(second.status,'completed');
 assert.equal(second.answer,'Continued with Staging.');
 assert.equal(toolCalls,2);
});

test('memory idempotency store mirrors durable execution fencing and terminal transitions',async()=>{
 const store=memoryIdempotencyStore();
 await store.create('op_1',{status:'started',executionId:'exec_1',operationId:'op_1'});
 await assert.rejects(()=>store.update('op_1',{status:'completed',executionId:'exec_other',output:{ok:true}}),/AGENT_IDEMPOTENCY_EXECUTION_MISMATCH/);
 await store.update('op_1',{status:'completed',executionId:'exec_1',operationId:'op_1',output:{ok:true}});
 await assert.rejects(()=>store.update('op_1',{status:'started',executionId:'exec_1',operationId:'op_1',leaseExpiresAt:new Date(Date.now()+1000).toISOString()}),/IDEMPOTENCY_TRANSITION_DENIED/);
 await store.create('op_hold',{status:'pending_input',tool:'ask_owner',arguments:{prompt:'Vilken miljö?'}});
 await store.update('op_hold',{status:'started',executionId:'exec_hold',operationId:'op_hold',leaseExpiresAt:new Date(Date.now()+1000).toISOString(),tool:'ask_owner',arguments:{prompt:'Vilken miljö?'}});
 await store.update('op_hold',{status:'pending_input',executionId:'exec_hold',tool:'ask_owner',arguments:{prompt:'Vilken miljö?'}});
 assert.equal((await store.get('op_hold')).status,'pending_input');
 await store.create('op_2',{status:'started',executionId:'exec_2',operationId:'op_2'});
 await store.update('op_2',{status:'unknown',executionId:'exec_2',operationId:'op_2'});
 await assert.rejects(()=>store.update('op_2',{status:'completed',executionId:'exec_2',operationId:'op_2',output:{ok:true}}),/IDEMPOTENCY_TRANSITION_DENIED/);
 await assert.rejects(()=>store.update('op_2',{status:'completed',executionId:'exec_2',operationId:'op_2',output:{ok:true},reconciliation:{status:'completed',evidence:{}}}),/IDEMPOTENCY_TRANSITION_DENIED/);
 await store.update('op_2',{status:'completed',executionId:'exec_2',operationId:'op_2',output:{ok:true},reconciliation:{status:'completed',evidence:{provider:'test',state:'committed'}}});
 assert.equal((await store.get('op_2')).status,'completed');
});
test('repeated unknown recovery cannot overwrite the first durable unknown receipt',async()=>{
 const store=memoryIdempotencyStore();
 await store.create('op_3',{status:'started',executionId:'exec_3',operationId:'op_3'});
 await store.update('op_3',{status:'unknown',executionId:'exec_3',operationId:'op_3',reason:'first'});
 await store.update('op_3',{status:'unknown',executionId:'exec_3',operationId:'op_3',reason:'later'});
 assert.equal((await store.get('op_3')).reason,'first');
});
test('tool activity exposes its declared purpose without exposing model reasoning',async()=>{
 const events=[];let turn=0;
 const registry=new ToolRegistry().register({name:'purpose_reader',description:'Read project metadata and return the current revision.',risk:'read',execute:async()=>({revision:4})});
 const model={complete:async()=>++turn===1?{kind:'tool_calls',calls:[{id:'purpose-1',name:'purpose_reader',arguments:{}}]}:{kind:'final',text:'Revision 4.'}};
 const result=await runAgent({runId:'tool-purpose',goal:'Read metadata',model,registry,authorizeTool:allow,answerPolicy,onEvent:event=>events.push(event)});
 assert.equal(result.status,'completed');
 assert.ok(events.some(event=>event.type==='agent.tool_started'&&event.toolPurpose==='Read project metadata and return the current revision.'));
});

test('overall run deadline bounds model calls and prevents retrying beyond the budget',async()=>{
 let calls=0;
 const model={complete:async()=>{calls++;return new Promise(()=>{});}};
 const result=await runAgent({runId:'model-run-budget',goal:'Wait for model',model,registry:new ToolRegistry(),authorizeTool:allow,answerPolicy,policy:runPolicy({maxRunMs:35,modelTimeoutMs:1000,maxModelRetries:2})});
 assert.equal(result.status,'blocked');
 assert.equal(result.reason,'RUN_TIME_BUDGET');
 assert.equal(calls,1);
});

test('tool timeout is capped by the remaining run deadline and recorded as unknown',async()=>{
 const events=[];
 const registry=new ToolRegistry().register({name:'slow_tool',description:'Wait indefinitely',risk:'read',timeoutMs:1000,execute:async()=>new Promise(()=>{})});
 const model={complete:async()=>({kind:'tool_calls',calls:[{id:'slow-1',name:'slow_tool',arguments:{}}]})};
 const result=await runAgent({runId:'tool-run-budget',goal:'Run a bounded tool',model,registry,authorizeTool:allow,answerPolicy,onEvent:event=>events.push(event),policy:runPolicy({maxRunMs:50,modelTimeoutMs:1000,toolTimeoutMs:1000,maxModelRetries:0})});
 assert.equal(result.status,'blocked');
 assert.equal(result.reason,'RUN_TIME_BUDGET');
 assert.ok(events.some(event=>event.type==='agent.run_budget_exhausted'&&event.reason==='RUN_TIME_BUDGET'));
 assert.ok(result.receipts.some(receipt=>receipt.name==='slow_tool'&&receipt.status==='unknown'&&receipt.output.error==='RUN_TIME_BUDGET'));
});

test('interrupted dispatched tool effects remain unknown and expose a stable reconciliation operation id',async()=>{
 const controller=new AbortController(),store=memoryIdempotencyStore(),events=[];
 let executions=0,operationId=null,executionId=null;
 const registry=new ToolRegistry().register({
  name:'external_write',description:'Perform an external write',risk:'write',
  execute:async(_args,context)=>{
   executions++;operationId=context.operationId;executionId=context.executionId;
   controller.abort();
   await new Promise(resolve=>setTimeout(resolve,10));
   return {committed:true};
  }
 });
 const model={complete:async()=>({kind:'tool_calls',calls:[{name:'external_write',arguments:{record:'r-1'}}]})};
 const first=await runAgent({
  runId:'interrupted-external-write',goal:'Perform one external write',model,registry,
  authorizeTool:allow,answerPolicy,idempotency:store,signal:controller.signal,
  policy:runPolicy({maxSteps:1}),onEvent:event=>events.push(event)
 });
 assert.equal(first.status,'cancelled');
 assert.equal(executions,1);
 assert.ok(operationId);
 assert.ok(executionId);
 const persisted=await store.get(operationId);
 assert.equal(persisted.status,'unknown');
 assert.equal(persisted.operationId,operationId);
 assert.ok(events.some(event=>event.type==='agent.tool_outcome_unknown'&&event.operationId===operationId&&event.reconciliationRequired));
 const resumed=await runAgent({
  runId:'interrupted-external-write',goal:'Reconcile the previous write',model,registry,
  authorizeTool:allow,answerPolicy,idempotency:store,policy:runPolicy({maxSteps:1})
 });
 assert.equal(executions,1,'an unknown external effect must never be blindly replayed');
 assert.ok(resumed.receipts.some(receipt=>receipt.status==='unknown'));
});

test('provider evidence reconciles an unknown external effect without executing it again',async()=>{
 const controller=new AbortController(),store=memoryIdempotencyStore(),events=[];
 let executions=0,reconciliations=0,operationId=null;
 const registry=new ToolRegistry().register({
  name:'external_write',description:'Perform an external write',risk:'write',
  execute:async(_args,context)=>{executions++;operationId=context.operationId;controller.abort();await new Promise(resolve=>setTimeout(resolve,10));return {committed:true};},
  reconcile:async(_args,context)=>{reconciliations++;assert.equal(context.operationId,operationId);return {status:'completed',output:{committed:true,remoteId:'remote-7'},evidence:{provider:'test-provider',operationId:context.operationId,state:'committed'}};}
 });
 const model={complete:async()=>({kind:'tool_calls',calls:[{name:'external_write',arguments:{record:'r-7'}}]})};
 const first=await runAgent({runId:'reconcile-external-write',goal:'Perform one external write',model,registry,authorizeTool:allow,answerPolicy,idempotency:store,signal:controller.signal,policy:runPolicy({maxSteps:1})});
 assert.equal(first.status,'cancelled');
 assert.equal((await store.get(operationId)).status,'unknown');
 const resumed=await runAgent({runId:'reconcile-external-write',goal:'Perform one external write',model,registry,authorizeTool:allow,answerPolicy,idempotency:store,policy:runPolicy({maxSteps:1}),onEvent:event=>events.push(event)});
 assert.equal(executions,1,'reconciliation must never dispatch the original side effect again');
 assert.equal(reconciliations,1);
 const recovered=await store.get(operationId);
 assert.equal(recovered.status,'completed');
 assert.deepEqual(recovered.output,{committed:true,remoteId:'remote-7'});
 assert.equal(recovered.reconciliation.status,'completed');
 assert.ok(events.some(event=>event.type==='agent.tool_reconciled'&&event.operationId===operationId));
 assert.ok(resumed.receipts.some(receipt=>receipt.status==='duplicate'));
});

test('a closed-loop decision reads mission verification written directly to the run journal', async () => {
  const journal = new RunJournal({ runId: 'closed-loop-journal-verification', store: memoryJournalStore() });
  const digest = 'b'.repeat(64);
  let turns = 0;
  const registry = new ToolRegistry()
    .register({
      name: 'record_verified_task', description: 'Record an already verified mission task', risk: 'read',
      execute: async () => {
        await journal.append({
          kind: 'mission', name: 'mission.task_completed', status: 'completed',
          input: { taskId: 'repair' }, output: { verification: 'passed', resultDigest: digest }
        });
        return { recorded: true };
      }
    })
    .register({
      name: 'read_probe', description: 'Read a probe', risk: 'read',
      execute: async () => { throw new Error('TOOL_EXECUTION_FAILED'); }
    });
  const result = await runAgent({
    runId: 'closed-loop-journal-verification', goal: 'Use verified mission evidence', journal, registry, authorizeTool: allow, answerPolicy,
    model: { complete: async () => ++turns === 1
      ? { kind: 'tool_calls', calls: [{ id: 'record-1', name: 'record_verified_task', arguments: {} }] }
      : { kind: 'tool_calls', calls: [{ id: 'probe-1', name: 'read_probe', arguments: {} }] } },
    policy: runPolicy({ maxSteps: 3 })
  });
  const decision = result.receipts.find(row => row.name === 'closed_loop.decision')
    ?? journal.entries.find(row => row.name === 'closed_loop.decision');
  assert.equal(decision?.output?.verify?.status, 'passed');
  assert.equal(decision?.output?.authority?.claimsSuccess, false);
});

test('mission intelligence reads same-run verification written directly to the journal', async () => {
  const journal = new RunJournal({ runId: 'intelligence-journal-verification', store: memoryJournalStore() });
  const digest = 'c'.repeat(64);
  let turns = 0;
  let sawPassed = false;
  const registry = new ToolRegistry().register({
    name: 'record_verified_task', description: 'Record an already verified mission task', risk: 'read',
    execute: async () => {
      await journal.append({
        kind: 'mission', name: 'mission.task_completed', status: 'completed',
        input: { taskId: 'repair' }, output: { verification: 'passed', resultDigest: digest }
      });
      return { recorded: true };
    }
  });
  await runAgent({
    runId: 'intelligence-journal-verification', goal: 'Use verified mission evidence', journal, registry,
    authorizeTool: allow, answerPolicy, missionMemory: true,
    model: { complete: async ({ messages }) => {
      turns += 1;
      if (turns === 1) return { kind: 'tool_calls', calls: [{ id: 'record-1', name: 'record_verified_task', arguments: {} }] };
      const intel = messages.filter(message => message.role === 'system' && typeof message.content === 'string')
        .map(message => message.content).join('\n');
      sawPassed = /Verification: passed/.test(intel);
      return { kind: 'final', text: 'The current revision has independent verification.' };
    } },
    policy: runPolicy({ maxSteps: 3 })
  });
  assert.equal(sawPassed, true);
  assert.equal(journal.entries.some(row => row.name === 'mission.task_completed'), true);
});

test('delivered receipts include same-run mission verification written to the journal', async () => {
  const journal = new RunJournal({ runId: 'delivery-journal-verification', store: memoryJournalStore() });
  const digest = 'd'.repeat(64);
  let turns = 0;
  const registry = new ToolRegistry().register({
    name: 'record_verified_task', description: 'Record an already verified mission task', risk: 'read',
    execute: async () => {
      await journal.append({
        kind: 'mission', name: 'mission.task_completed', status: 'completed',
        input: { taskId: 'repair', projectId: 'a'.repeat(32), missionId: 'mission-1', planDigest: 'e'.repeat(64) },
        output: { verification: 'passed', resultDigest: digest }
      });
      return { recorded: true };
    }
  });
  const result = await runAgent({
    runId: 'delivery-journal-verification', goal: 'Use verified mission evidence', journal, registry,
    authorizeTool: allow, answerPolicy,
    model: { complete: async () => ++turns === 1
      ? { kind: 'tool_calls', calls: [{ id: 'record-1', name: 'record_verified_task', arguments: {} }] }
      : { kind: 'final', text: 'The current revision has independent verification.' } },
    policy: runPolicy({ maxSteps: 3 })
  });
  assert.equal(result.receipts.some(row => row.name === 'mission.task_completed' && row.output?.verification === 'passed'), true);
});

test('an unknown write records a closed-loop reconcile decision and does not authorize a retry', async () => {
  const registry = new ToolRegistry().register({
    name: 'write_record', description: 'Write a project record', risk: 'write',
    execute: async () => { throw new Error('TOOL_TIMEOUT_UNKNOWN'); }
  });
  const result = await runAgent({
    runId: 'closed-loop-unknown-write', goal: 'Store a record', registry, authorizeTool: allow, answerPolicy,
    idempotency: memoryIdempotencyStore(),
    model: { complete: async () => ({ kind: 'tool_calls', calls: [{ name: 'write_record', arguments: {} }] }) },
    policy: runPolicy({ maxSteps: 1 })
  });
  const decision = result.receipts.find(row => row.name === 'closed_loop.decision');
  assert.equal(decision?.output?.execute?.nextAction, 'reconcile');
  assert.equal(decision?.output?.execute?.retryAllowed, false);
  assert.equal(decision?.output?.authority?.claimsSuccess, false);
});

test('an unknown write is reconciled in the same run when provider evidence proves completion', async () => {
  let writes = 0, checks = 0;
  const registry = new ToolRegistry().register({
    name: 'write_record', description: 'Write a project record', risk: 'write',
    execute: async () => { writes++; throw new Error('TOOL_TIMEOUT_UNKNOWN'); },
    reconcile: async () => { checks++; return { status: 'completed', output: { stored: true }, evidence: { version: 3 } }; }
  });
  const result = await runAgent({
    runId: 'same-run-reconciliation', goal: 'Store a record', registry, authorizeTool: allow, answerPolicy,
    idempotency: memoryIdempotencyStore(),
    model: { complete: async () => ({ kind: 'tool_calls', calls: [{ name: 'write_record', arguments: {} }] }) },
    policy: runPolicy({ maxSteps: 1 })
  });
  assert.equal(writes, 1);
  assert.equal(checks, 1);
  assert.ok(result.receipts.some(row => row.name === 'write_record' && row.status === 'unknown'));
  assert.ok(result.receipts.some(row => row.name === 'write_record' && row.status === 'duplicate' && row.output?.reconciled === true));
});

test('delayed reconciliation uses the policy timeout when the tool has no override', async () => {
  const store = memoryIdempotencyStore();
  let writes = 0, checks = 0;
  const registry = new ToolRegistry().register({
    name: 'write_record', description: 'Write a project record', risk: 'write',
    execute: async () => { writes++; throw new Error('TOOL_TIMEOUT_UNKNOWN'); },
    reconcile: async (_args, { signal }) => {
      checks++;
      await new Promise(resolve => setTimeout(resolve, 20));
      if (signal.aborted) return null;
      return { status: 'completed', output: { stored: true }, evidence: { version: 3 } };
    }
  });
  const task = {
    runId: 'delayed-reconciliation', goal: 'Store a record', registry, idempotency: store,
    authorizeTool: allow, answerPolicy, policy: runPolicy({ maxSteps: 1, toolTimeoutMs: 500 }),
    model: { complete: async () => ({ kind: 'tool_calls', calls: [{ name: 'write_record', arguments: {} }] }) }
  };
  await runAgent(task);
  const resumed = await runAgent(task);
  assert.equal(writes, 1);
  assert.equal(checks, 1);
  assert.equal(resumed.receipts.find(row => row.name === 'write_record').status, 'duplicate');
});

test('reconciliation refuses a completed claim when the receipt adapter returns no durable output',async()=>{
 const controller=new AbortController(),store=memoryIdempotencyStore();
 let executions=0,operationId=null;
 const registry=new ToolRegistry().register({
  name:'external_write',description:'Perform an external write',risk:'write',
  execute:async(_args,context)=>{executions++;operationId=context.operationId;controller.abort();await new Promise(resolve=>setTimeout(resolve,10));return {committed:true};},
  reconcile:async()=>({status:'completed',output:{committed:true},evidence:{provider:'test-provider',state:'committed'}}),
  toReceiptOutput:()=>undefined
 });
 const model={complete:async()=>({kind:'tool_calls',calls:[{name:'external_write',arguments:{record:'r-8'}}]})};
 const first=await runAgent({runId:'reconcile-invalid-receipt',goal:'Perform one external write',model,registry,authorizeTool:allow,answerPolicy,idempotency:store,signal:controller.signal,policy:runPolicy({maxSteps:1})});
 assert.equal(first.status,'cancelled');
 const resumed=await runAgent({runId:'reconcile-invalid-receipt',goal:'Perform one external write',model,registry,authorizeTool:allow,answerPolicy,idempotency:store,policy:runPolicy({maxSteps:1})});
 assert.equal(executions,1);
 assert.equal((await store.get(operationId)).status,'unknown');
 assert.ok(resumed.receipts.some(receipt=>receipt.status==='unknown'));
});

test('answer-policy repair timeout falls back to a receipt-grounded safe answer instead of failing the run',async()=>{
 let calls=0;const events=[];
 const model={complete:async()=>{calls++;if(calls===1)return {kind:'final',text:'I built and tested the project.'};throw Object.assign(new Error('MODEL_TIMEOUT'),{code:'MODEL_TIMEOUT'});}};
 const policy={validate:async()=>({ok:false,violations:['UNSUPPORTED_BUILD_CLAIM']}),strip:async()=>'I cannot verify that the build or tests completed.'};
 const result=await runAgent({runId:'answer-repair-timeout',goal:'Build the project',model,registry:new ToolRegistry(),authorizeTool:allow,answerPolicy:policy,onEvent:event=>events.push(event)});
 assert.equal(calls,2);
 assert.equal(result.status,'completed_with_caveat');
 assert.equal(result.answer,'I cannot verify that the build or tests completed.');
 assert.ok(events.some(event=>event.type==='agent.answer_repair_unavailable'&&event.reason==='MODEL_TIMEOUT'));
});

test('successful answer repair journals and emits its own model cost telemetry',async()=>{
 let calls=0;const events=[];
 const model={complete:async()=>{
  calls++;
  return calls===1
   ?{kind:'final',text:'I built and tested the project.',telemetry:{costUsd:0.001,costSource:'provider',inputTokens:100,outputTokens:20}}
   :{kind:'final',text:'The project work is not verified yet.',telemetry:{costUsd:0.002,costSource:'provider',inputTokens:120,outputTokens:30}};
 }};
 let validations=0;
 const policy={validate:async text=>++validations===1?{ok:false,violations:['UNSUPPORTED_BUILD_CLAIM']}:{ok:text.includes('not verified'),violations:[]},strip:async text=>text};
 const result=await runAgent({runId:'answer-repair-cost',goal:'Build the project',model,registry:new ToolRegistry(),authorizeTool:allow,answerPolicy:policy,onEvent:event=>events.push(event)});
 assert.equal(result.status,'completed_with_caveat');
 assert.equal(calls,2);
 const receipt=result.receipts.find(item=>item.kind==='model'&&item.name==='answer_repair');
 assert.equal(receipt?.status,'ok');
 assert.equal(receipt?.output?.telemetry?.costUsd,0.002);
 const completed=events.find(event=>event.type==='agent.answer_repair_completed');
 assert.equal(completed?.telemetry?.costUsd,0.002);
});

test('agent runs a typed tool, journals it and validates final answer',async()=>{
 const registry=new ToolRegistry().register({name:'read_file',description:'Read project file',risk:'read',execute:async({path})=>({text:'hello '+path})});
 let calls=0;
 const model={complete:async()=>{calls++;return calls===1?{kind:'tool_calls',calls:[{name:'read_file',arguments:{path:'README.md'}}]}:{kind:'final',text:'I read the README.'};}};
 const result=await runAgent({runId:'run-1',goal:'Read the README',model,registry,authorizeTool:allow,answerPolicy});
 assert.equal(result.status,'completed'); assert.equal(result.receipts.filter(x=>x.kind==='tool'&&x.status==='ok').length,1); assert.equal(await result.journal.verify(),true);
});
test('external tools are held for approval and never executed by the loop',async()=>{
 let executed=false; const registry=new ToolRegistry().register({name:'publish_site',description:'Publish',risk:'external',execute:async()=>{executed=true;}});
 const model={complete:async()=>({kind:'tool_calls',calls:[{name:'publish_site',arguments:{target:'production'}}]})};
 const result=await runAgent({runId:'run-2',goal:'Publish',model,registry,authorizeTool:allow,answerPolicy});
 assert.equal(result.status,'awaiting_approval'); assert.equal(executed,false);
});
test('policy-denied tools are blocked without execution',async()=>{
 let executed=false; const registry=new ToolRegistry().register({name:'delete_data',description:'Delete',risk:'write',execute:async()=>{executed=true;}});
 const model={complete:async()=>({kind:'tool_calls',calls:[{name:'delete_data',arguments:{id:'x'}}]})};
 const events=[];
 const result=await runAgent({runId:'run-3',goal:'Delete',model,registry,authorizeTool:async()=>({allowed:false,reason:'DENIED'}),answerPolicy,policy:runPolicy({maxSteps:1}),onEvent:event=>events.push(event)});
 assert.equal(executed,false); assert.ok(result.receipts.some(x=>x.status==='blocked'&&x.output?.reason==='DENIED'));
 assert.ok(events.some(event=>event.type==='agent.tool_blocked'&&event.reason==='DENIED'));
});

test('blocked tools tell the model and the event stream why authorization failed',async()=>{
 let turn=0; const seen=[];
 const registry=new ToolRegistry().register({name:'browser_act',description:'Act',risk:'write',execute:async()=>{throw new Error('should not run');}});
 const model={complete:async input=>{
  turn++;
  if(turn===1)return {kind:'tool_calls',calls:[{id:'act-1',name:'browser_act',arguments:{type:'click',ref:'e1'}}]};
  seen.push(input.messages.filter(message=>message.role==='tool').map(message=>message.content));
  return {kind:'final',text:'The click was blocked.'};
 }};
 const events=[];
 const result=await runAgent({runId:'blocked-reason',goal:'Click',model,registry,authorizeTool:async()=>({allowed:false,reason:'BROWSER_APPROVAL_GATE_FAILED'}),answerPolicy,policy:runPolicy({maxSteps:3}),onEvent:event=>events.push(event)});
 assert.equal(result.status,'completed');
 assert.match(JSON.stringify(seen),/BROWSER_APPROVAL_GATE_FAILED/);
 assert.ok(events.some(event=>event.type==='agent.tool_blocked'&&event.reason==='BROWSER_APPROVAL_GATE_FAILED'));
});
test('same run and exact arguments are idempotent across resumed attempts',async()=>{
 let executions=0; const registry=new ToolRegistry().register({name:'read_data',description:'Read',risk:'read',execute:async()=>{executions++;return {value:1};}});
 const store=memoryIdempotencyStore(),model={complete:async()=>({kind:'tool_calls',calls:[{name:'read_data',arguments:{id:1}}]})};
 await runAgent({runId:'run-4',goal:'Read',model,registry,authorizeTool:allow,answerPolicy,idempotency:store,policy:runPolicy({maxSteps:1})});
 const result=await runAgent({runId:'run-4',goal:'Read again',model,registry,authorizeTool:allow,answerPolicy,idempotency:store,policy:runPolicy({maxSteps:1})});
 assert.equal(executions,1); assert.ok(result.receipts.some(x=>x.status==='duplicate'));
});
test('answer policy retries once without tools and checks the revised answer',async()=>{
 const registry=new ToolRegistry(); let modelCalls=0,validationCalls=0;
 const model={complete:async({tools})=>{modelCalls++;if(modelCalls===1)return {kind:'final',text:'I deployed it.'};assert.deepEqual(tools,[]);return {kind:'final',text:'I did not deploy it.'};}};
 const guard={validate:async text=>{validationCalls++;return {ok:text.includes('did not')};},strip:async()=>'Only verified facts are available.'};
 const result=await runAgent({runId:'run-5',goal:'Deploy',model,registry,authorizeTool:allow,answerPolicy:guard});
 assert.equal(modelCalls,2);assert.equal(validationCalls,2);assert.equal(result.status,'completed_with_caveat');assert.equal(result.answer,'I did not deploy it.');
});
test('journal hydrates and verifies persisted hash chain',async()=>{
 const store=memoryJournalStore(),first=new RunJournal({runId:'run-journal',store});
 await first.append({kind:'tool',name:'read',status:'ok',input:{file:'a'},output:{bytes:1}});
 await first.append({kind:'model',name:'complete',status:'ok'});
 const resumed=await new RunJournal({runId:'run-journal',store}).hydrate();
 assert.equal(resumed.entries.length,2);assert.equal(await resumed.verify(),true);
 await resumed.append({kind:'tool',name:'read',status:'ok'});assert.equal(await resumed.verify(),true);
});
test('tool timeout is recorded unknown and a safe read may retry once',async()=>{
 let executions=0;const registry=new ToolRegistry().register({name:'slow_read',description:'Slow read',risk:'read',execute:async()=>{
  executions++;await new Promise(resolve=>setTimeout(resolve,30));return {value:'late'};
 }});
 const store=memoryIdempotencyStore(),model={complete:async()=>({kind:'tool_calls',calls:[{name:'slow_read',arguments:{id:'one'}}]})};
 const policy=runPolicy({maxSteps:1,toolTimeoutMs:5});
 await runAgent({runId:'run-timeout',goal:'Read slowly',model,registry,authorizeTool:allow,answerPolicy,idempotency:store,policy});
 const second=await runAgent({runId:'run-timeout',goal:'Retry read',model,registry,authorizeTool:allow,answerPolicy,idempotency:store,policy});
 const third=await runAgent({runId:'run-timeout',goal:'Retry read again',model,registry,authorizeTool:allow,answerPolicy,idempotency:store,policy});
 assert.equal(executions,2);
 assert.ok(second.receipts.some(x=>x.status==='unknown'));
 assert.ok(third.receipts.some(x=>x.name==='slow_read'&&x.status==='unknown'));
});

test('an unknown write timeout is not retried',async()=>{
 let writes=0;
 const registry=new ToolRegistry().register({name:'slow_write',description:'Slow write',risk:'write',execute:async()=>{
  writes++;throw new Error('TOOL_TIMEOUT_UNKNOWN');
 }});
 const store=memoryIdempotencyStore(),model={complete:async()=>({kind:'tool_calls',calls:[{name:'slow_write',arguments:{id:'one'}}]})};
 const policy=runPolicy({maxSteps:1,toolTimeoutMs:50});
 await runAgent({runId:'run-write-timeout',goal:'Write slowly',model,registry,authorizeTool:allow,answerPolicy,idempotency:store,policy});
 await runAgent({runId:'run-write-timeout',goal:'Retry write',model,registry,authorizeTool:allow,answerPolicy,idempotency:store,policy});
 assert.equal(writes,1);
});

test('a resumed started tool call is durably marked unknown and never replayed',async()=>{
 const runId='run-crash-recovery',toolName='charge_card',args={invoice:'invoice-7'};
 const key='act_'+createHash('sha256').update(runId+':'+toolName+':'+canonicalJson(args)).digest('hex').slice(0,32);
 const store=memoryIdempotencyStore();
 await store.create(key,{status:'started',executionId:'crashed-execution',leaseExpiresAt:new Date(0).toISOString(),tool:toolName,arguments:args});
 let executions=0;
 const registry=new ToolRegistry().register({
  name:toolName,description:'Charge one invoice',risk:'write',
  execute:async()=>{executions++;return {charged:true};}
 });
 const model={complete:async()=>({kind:'tool_calls',calls:[{name:toolName,arguments:args}]})};
 const result=await runAgent({
  runId,goal:'Recover after worker restart',model,registry,authorizeTool:allow,answerPolicy,
  idempotency:store,policy:runPolicy({maxSteps:1})
 });
 assert.equal(executions,0);
 assert.equal((await store.get(key)).status,'unknown');
 assert.equal((await store.get(key)).recoveryReason,'EXECUTION_LEASE_EXPIRED_OUTCOME_UNKNOWN');
 assert.ok(result.receipts.some(receipt=>receipt.status==='unknown'));
});

test('an unexpired tool lease is reported in progress and is not stolen by a concurrent run',async()=>{
 const runId='run-live-lease',toolName='write_record',args={id:'record-2'};
 const key='act_'+createHash('sha256').update(runId+':'+toolName+':'+canonicalJson(args)).digest('hex').slice(0,32);
 const store=memoryIdempotencyStore();
 await store.create(key,{
  status:'started',executionId:'active-execution',
  leaseExpiresAt:new Date(Date.now()+60_000).toISOString(),
  tool:toolName,arguments:args
 });
 let executions=0;
 const registry=new ToolRegistry().register({
  name:toolName,description:'Write one record',risk:'write',
  execute:async()=>{executions++;return {written:true};}
 });
 const model={complete:async()=>({kind:'tool_calls',calls:[{name:toolName,arguments:args}]})};
 const result=await runAgent({
  runId,goal:'Do not duplicate active write',model,registry,authorizeTool:allow,answerPolicy,
  idempotency:store,policy:runPolicy({maxSteps:1})
 });
 assert.equal(executions,0);
 assert.equal((await store.get(key)).status,'started');
 assert.ok(result.receipts.some(receipt=>receipt.status==='in_progress'));
});


test('agent preserves provider call IDs across the tool round trip and emits activity', async () => {
 const events=[],seen=[];
 const registry=new ToolRegistry().register({name:'search_web',description:'Search web',risk:'read',execute:async({query})=>({query,found:true})});
 let turn=0;
 const model={complete:async({messages})=>{
  seen.push(structuredClone(messages));turn++;
  return turn===1
   ? {kind:'tool_calls',calls:[{id:'call-provider-42',name:'search_web',arguments:{query:'NyaNinja'}}]}
   : {kind:'final',text:'Search completed.'};
 }};
 const result=await runAgent({
  runId:'run-tool-call-id',goal:'Search for NyaNinja',model,registry,authorizeTool:allow,answerPolicy,
  onEvent:event=>events.push(event)
 });
 assert.equal(result.status,'completed');
 assert.equal(seen[1].some(message=>message.role==='assistant'&&message.toolCalls?.[0]?.id==='call-provider-42'),true);
 assert.equal(seen[1].some(message=>message.role==='tool'&&message.toolCallId==='call-provider-42'),true);
 assert.ok(events.some(event=>event.type==='agent.tool_started'&&event.name==='search_web'));
 assert.ok(events.some(event=>event.type==='agent.tool_completed'&&event.name==='search_web'));
});


test('nested capability events are forwarded through the single Operator stream', async () => {
 const events=[];
 const registry=new ToolRegistry().register({
  name:'build_game',description:'Build a game',risk:'write',
  execute:async(_args,{onEvent})=>{
   onEvent({type:'repair.evaluation_started',candidateId:'game-candidate-1'});
   onEvent({type:'repair.evaluation_completed',candidateId:'game-candidate-1',status:'completed',exitCode:0,testsPassed:true,evaluatorTrusted:true});
   return {status:'candidate_selected_pending_review'};
  }
 });
 let turn=0;
 const model={complete:async()=>++turn===1
  ? {kind:'tool_calls',calls:[{name:'build_game',arguments:{prompt:'small platform game'}}]}
  : {kind:'final',text:'Candidate prepared for review.'}};
 const result=await runAgent({
  runId:'run-nested-progress',goal:'Build a game',model,registry,authorizeTool:allow,answerPolicy,
  onEvent:event=>events.push(event)
 });
 assert.equal(result.status,'completed');
 assert.ok(events.some(event=>event.type==='repair.evaluation_started'&&event.candidateId==='game-candidate-1'));
 assert.ok(events.some(event=>event.type==='repair.evaluation_completed'&&event.testsPassed===true));
});


test('transient model failure is recovered automatically without replaying tools', async () => {
 const events=[];let calls=0;
 const model={complete:async()=>{
  calls++;
  if(calls===1){const error=new Error('XAI_RATE_LIMITED');error.retryable=true;throw error;}
  return {kind:'final',text:'Recovered response.'};
 }};
 const result=await runAgent({
  runId:'run-model-auto-retry',goal:'Continue after a transient provider outage',
  model,registry:new ToolRegistry(),authorizeTool:allow,answerPolicy,
  policy:runPolicy({maxModelRetries:2,retryBaseDelayMs:1}),
  onEvent:event=>events.push(event)
 });
 assert.equal(result.status,'completed');
 assert.equal(result.answer,'Recovered response.');
 assert.equal(calls,2);
 assert.equal(events.filter(event=>event.type==='agent.model_retry').length,1);
});

test('machine-coded safe xAI response failure retries despite a descriptive message', async () => {
 let calls=0;
 const model={complete:async()=>{
  calls++;
  if(calls===1){
   const error=new Error('upstream temporarily unavailable');
   error.code='XAI_RESPONSE_FAILED';
   error.retryable=true;
   throw error;
  }
  return {kind:'final',text:'Provider recovered.'};
 }};
 const result=await runAgent({
  runId:'run-machine-coded-safe-retry',goal:'Continue after a safe provider rejection',
  model,registry:new ToolRegistry(),authorizeTool:allow,answerPolicy,
  policy:runPolicy({maxModelRetries:1,retryBaseDelayMs:1})
 });
 assert.equal(result.status,'completed');
 assert.equal(result.answer,'Provider recovered.');
 assert.equal(calls,2);
});

test('machine-coded ambiguous xAI failure is never retried without explicit safety', async () => {
 let calls=0;
 const model={complete:async()=>{
  calls++;
  const error=new Error('request may have been accepted');
  error.code='XAI_RESPONSE_FAILED';
  error.retryable=false;
  throw error;
 }};
 const result=await runAgent({
  runId:'run-machine-coded-unsafe-retry',goal:'Do not duplicate a potentially billed provider request',
  model,registry:new ToolRegistry(),authorizeTool:allow,answerPolicy,
  policy:runPolicy({maxModelRetries:2,retryBaseDelayMs:1})
 });
 assert.equal(result.status,'failed');
 assert.equal(result.reason,'XAI_RESPONSE_FAILED');
 assert.equal(calls,1);
});

test('provider cooldown beyond inline retry ceiling never triggers an early request', async () => {
 let calls=0;const events=[];
 const model={complete:async()=>{calls++;const error=new Error('XAI_RATE_LIMITED');error.retryable=true;error.retryAfterMs=60000;throw error;}};
 const result=await runAgent({
  runId:'run-provider-long-cooldown',goal:'Respect provider cooldown',
  model,registry:new ToolRegistry(),authorizeTool:allow,answerPolicy,
  policy:runPolicy({maxModelRetries:3,retryBaseDelayMs:1}),
  onEvent:event=>events.push(event)
 });
 assert.equal(result.status,'failed');
 assert.equal(calls,1);
 assert.equal(events.some(event=>event.type==='agent.model_retry'),false);
});

test('ambiguous paid provider failures are not automatically retried', async () => {
 let calls=0;const events=[];
 const model={complete:async()=>{calls++;const error=new Error('XAI_NETWORK_ERROR');error.retryable=false;throw error;}};
 const result=await runAgent({
  runId:'run-ambiguous-provider-failure',goal:'Do not duplicate a potentially billed request',
  model,registry:new ToolRegistry(),authorizeTool:allow,answerPolicy,
  policy:runPolicy({maxModelRetries:3,retryBaseDelayMs:1}),
  onEvent:event=>events.push(event)
 });
 assert.equal(result.status,'failed');
 assert.equal(calls,1);
 assert.equal(events.some(event=>event.type==='agent.model_retry'),false);
});

test('model retry budget is bounded and permanent errors are not retried', async () => {
 let calls=0;const events=[];
 const model={complete:async()=>{calls++;throw new Error('XAI_API_KEY_INVALID');}};
 const result=await runAgent({
  runId:'run-model-no-retry',goal:'Do not retry permanent configuration errors',
  model,registry:new ToolRegistry(),authorizeTool:allow,answerPolicy,
  policy:runPolicy({maxModelRetries:3,retryBaseDelayMs:1}),
  onEvent:event=>events.push(event)
 });
 assert.equal(result.status,'failed');
 assert.equal(calls,1);
 assert.equal(events.some(event=>event.type==='agent.model_retry'),false);
});

test('cancellation during automatic recovery is terminal and does not make another model call', async () => {
 const controller=new AbortController();let calls=0;
 const events=[];
 const model={complete:async()=>{calls++;const error=new Error('XAI_RATE_LIMITED');error.retryable=true;throw error;}};
 const result=await runAgent({
  runId:'run-model-retry-cancel',goal:'Cancel retry safely',
  model,registry:new ToolRegistry(),authorizeTool:allow,answerPolicy,signal:controller.signal,
  policy:runPolicy({maxModelRetries:3,retryBaseDelayMs:1}),
  onEvent:event=>{events.push(event);if(event.type==='agent.model_retry')controller.abort();}
 });
 assert.equal(result.status,'cancelled');
 assert.equal(calls,1);
 assert.ok(events.some(event=>event.type==='agent.cancelled'));
});


test('tool adapters can send multimodal content to the model while redacting binary data from receipts', async () => {
 const imageData='QUJDREVGR0g=';
 const registry=new ToolRegistry().register({
  name:'browser_execute',description:'Capture a browser screenshot',risk:'write',
  execute:async()=>({status:'completed',result:{type:'browser_screenshot',mediaType:'image/png',data:imageData}}),
  toModelOutput:({output})=>[
   {type:'input_text',text:'Inspect this screenshot.'},
   {type:'input_image',image_url:'data:'+output.result.mediaType+';base64,'+output.result.data,detail:'high'}
  ],
  toReceiptOutput:({output})=>({status:output.status,result:{type:'browser_screenshot',mediaType:output.result.mediaType,bytes:8}})
 });
 let turn=0,secondMessages;
 const model={complete:async({messages})=>{
  turn++;
  if(turn===1)return {kind:'tool_calls',calls:[{id:'shot-1',name:'browser_execute',arguments:{}}]};
  secondMessages=messages;
  return {kind:'final',text:'I inspected the screenshot.'};
 }};
 const result=await runAgent({
  runId:'run-multimodal-tool',goal:'Capture and inspect the page',
  model,registry,authorizeTool:allow,answerPolicy
 });
 const toolMessage=secondMessages.find(message=>message.role==='tool');
 assert.equal(result.status,'completed');
 assert.equal(toolMessage.content[1].type,'input_image');
 assert.equal(toolMessage.content[1].image_url,'data:image/png;base64,'+imageData);
 assert.equal(JSON.stringify(result.receipts).includes(imageData),false);
 assert.equal(result.receipts.find(receipt=>receipt.kind==='tool').output.result.bytes,8);
});


test('executor rejects malformed tool arguments before any side effect and lets the model recover',async()=>{
 let executions=0,turn=0;const observed=[];
 const registry=new ToolRegistry().register({
  name:'read_project_file',description:'Read a project file',risk:'read',
  inputSchema:{
   type:'object',properties:{path:{type:'string',minLength:1,maxLength:240}},
   required:['path'],additionalProperties:false
  },
  execute:async({path})=>{executions++;return {path,content:'ok'};}
 });
 const model={complete:async({messages})=>{
  observed.push(structuredClone(messages));turn++;
  return turn===1
   ? {kind:'tool_calls',calls:[{id:'bad-args',name:'read_project_file',arguments:{path:'README.md',unexpected:'must be rejected'}}]}
   : {kind:'final',text:'The malformed call was rejected before execution.'};
 }};
 const result=await runAgent({
  runId:'run-tool-schema-enforcement',goal:'Inspect README safely',model,registry,
  authorizeTool:allow,answerPolicy
 });
 assert.equal(result.status,'completed');
 assert.equal(executions,0);
 assert.ok(result.receipts.some(receipt=>receipt.status==='blocked'&&receipt.output.reason==='TOOL_ARGUMENTS_INVALID'));
 const toolReply=observed[1].find(message=>message.role==='tool'&&message.toolCallId==='bad-args');
 assert.match(JSON.stringify(toolReply.content),/ADDITIONAL_PROPERTY_NOT_ALLOWED/);
 assert.match(JSON.stringify(toolReply.content),/tool was not executed/i);
});

test('tool argument validation supports nullable fields, patterns and nested object constraints',()=>{
 const schema={
  type:'object',properties:{
   expectedSha256:{type:['string','null'],pattern:'^[a-f0-9]{64}$'},
   options:{type:'object',properties:{mode:{type:'string',enum:['create','replace']}},required:['mode'],additionalProperties:false}
  },required:['expectedSha256','options'],additionalProperties:false
 };
 assert.equal(validateToolArguments(schema,{expectedSha256:null,options:{mode:'create'}}).ok,true);
 assert.equal(validateToolArguments(schema,{expectedSha256:'not-a-digest',options:{mode:'create'}}).code,'PATTERN_MISMATCH');
 assert.equal(validateToolArguments(schema,{expectedSha256:null,options:{mode:'unsafe'}}).code,'ENUM_MISMATCH');
 assert.equal(validateToolArguments(schema,{expectedSha256:null,options:{mode:'create',extra:true}}).code,'ADDITIONAL_PROPERTY_NOT_ALLOWED');
 assert.equal(validateToolArguments(schema,{expectedSha256:null,options:{mode:'create'},constructor:{polluted:true}}).code,'UNSAFE_PROPERTY_NAME');
});


test('tool failures return a bounded actionable diagnostic so the model can recover',async()=>{
 const seen=[];let turn=0;
 const registry=new ToolRegistry().register({
  name:'browser_execute',description:'Inspect a page in the browser',risk:'write',
  execute:async()=>{throw new Error('BROWSER_SESSION_EXPIRED');}
 });
 const model={complete:async({messages})=>{
  seen.push(structuredClone(messages));turn++;
  if(turn===1)return {kind:'tool_calls',calls:[{id:'browser-step-1',name:'browser_execute',arguments:{code:'inspect current page'}}]};
  return {kind:'final',text:'The browser session expired, so I could not inspect the page.'};
 }};
 const result=await runAgent({
  runId:'run-tool-failure-recovery-context',goal:'Inspect the current page',
  model,registry,authorizeTool:allow,answerPolicy
 });
 const feedback=seen[1].find(message=>message.role==='tool'&&message.toolCallId==='browser-step-1');
 assert.equal(result.status,'completed');
 assert.match(JSON.stringify(feedback.content),/BROWSER_SESSION_EXPIRED/);
 assert.match(JSON.stringify(feedback.content),/Do not blindly repeat/);
 assert.ok(result.receipts.some(receipt=>receipt.status==='failed'));
});


test('tool failure diagnostics reach the model and receipts with secrets redacted',async()=>{
 const seen=[];const events=[];let turn=0;
 const registry=new ToolRegistry().register({
  name:'terminal_exec',description:'Run a shell command',risk:'write',
  execute:async()=>{throw new Error('container snapshot failed: authorization=Bearer super-secret-token GITHUB_PAT=github_pat_abcdefghijklmnopqrstuvwxyz DATABASE_URL=postgres://private-user:private-pass@db.example/app');}
 });
 const model={complete:async({messages})=>{
  seen.push(structuredClone(messages));turn++;
  if(turn===1)return {kind:'tool_calls',calls:[{id:'terminal-step-1',name:'terminal_exec',arguments:{command:'true'}}]};
  return {kind:'final',text:'The isolated container snapshot failed; no build was completed.'};
 }};
 const result=await runAgent({
  runId:'run-tool-diagnostic-redaction',goal:'Build the project',
  model,registry,authorizeTool:allow,answerPolicy,onEvent:event=>events.push(event)
 });
 const feedback=seen[1].find(message=>message.role==='tool'&&message.toolCallId==='terminal-step-1');
 const feedbackText=JSON.stringify(feedback.content);
 assert.match(feedbackText,/container snapshot failed/);
 assert.doesNotMatch(feedbackText,/super-secret-token|github_pat_abcdefghijklmnopqrstuvwxyz|private-user|private-pass/);
 const failedEvent=events.find(event=>event.type==='agent.tool_failed'&&/container snapshot failed/.test(event.diagnostic));
 assert.ok(failedEvent);
 assert.doesNotMatch(failedEvent.diagnostic,/super-secret-token|github_pat_abcdefghijklmnopqrstuvwxyz|private-user|private-pass/);
 const failed=result.receipts.find(receipt=>receipt.status==='failed');
 assert.match(failed.output.error,/container snapshot failed/);
 assert.doesNotMatch(failed.output.error,/super-secret-token|github_pat_abcdefghijklmnopqrstuvwxyz|private-user|private-pass/);
});

test('bounded agent loop completes a 50-action mission without exhausting its configured horizon',async()=>{
 const executions=[];let modelCalls=0;
 const registry=new ToolRegistry().register({
  name:'advance_mission',description:'Complete one independently verifiable mission action.',risk:'read',
  inputSchema:{type:'object',properties:{index:{type:'integer',minimum:1,maximum:50}},required:['index'],additionalProperties:false},
  execute:async({index})=>{executions.push(index);return {index,verified:true};}
 });
 const model={complete:async()=>{
  modelCalls++;
  if(modelCalls<=50)return {kind:'tool_calls',calls:[{id:'mission-'+modelCalls,name:'advance_mission',arguments:{index:modelCalls}}]};
  return {kind:'final',text:'All 50 mission actions completed and verified.'};
 }};
 const result=await runAgent({
  runId:'mission-50-action-horizon',goal:'Execute 50 ordered independently verifiable actions.',
  model,registry,authorizeTool:allow,answerPolicy,
  policy:runPolicy({maxSteps:60,maxToolCalls:120,maxCallsPerStep:6,maxRunMs:10_000,modelTimeoutMs:1_000,toolTimeoutMs:1_000})
 });
 assert.equal(result.status,'completed');
 assert.equal(executions.length,50);
 assert.deepEqual(executions,Array.from({length:50},(_,index)=>index+1));
 assert.equal(result.receipts.filter(receipt=>receipt.kind==='tool'&&receipt.status==='ok').length,50);
 assert.equal(modelCalls,51);
});


test('completed idempotent tool output is replayed to the model after interruption without repeating the side effect',async()=>{
 const runId='run-replay-committed-tool-output',args={path:'src/main.js'};
 let executions=0;const observed=[];
 const registry=new ToolRegistry().register({
  name:'read_project_file',description:'Read a project file',risk:'read',
  inputSchema:{type:'object',properties:{path:{type:'string'}},required:['path'],additionalProperties:false},
  execute:async()=>{executions++;return {path:args.path,content:'export const answer = 42;'};}
 });
 const firstModel={complete:async()=>({
  kind:'tool_calls',calls:[{id:'read-once',name:'read_project_file',arguments:args}]
 })};
 const resumedModel={complete:async({messages})=>{
  observed.push(structuredClone(messages));
  if(observed.length===1)return {kind:'tool_calls',calls:[{id:'read-once',name:'read_project_file',arguments:args}]};
  return {kind:'final',text:'The file was read and its committed output was replayed.'};
 }};
 const idempotency=memoryIdempotencyStore();
 const base={runId,goal:'Read the project file',registry,authorizeTool:allow,answerPolicy,idempotency};
 await runAgent({...base,model:firstModel,policy:runPolicy({maxSteps:1})});
 const resumed=await runAgent({...base,model:resumedModel,policy:runPolicy({maxSteps:2})});
 assert.equal(executions,1,'a committed tool side effect must never run twice');
 const replay=observed[1].find(message=>message.role==='tool'&&message.toolCallId==='read-once');
 assert.ok(replay);
 assert.match(JSON.stringify(replay.content),/export const answer = 42/);
 assert.match(JSON.stringify(replay.content),/replayed/);
 assert.ok(resumed.receipts.some(receipt=>receipt.status==='duplicate'));
});


test('tool registry exposes versioned capability and effect contracts and filters model discovery',()=>{
 const registry=new ToolRegistry()
  .register({name:'read_project',description:'Read a project file',risk:'read',capabilities:['workspace.read'],effects:['workspace.read'],version:'2.1.0',outputSchema:{type:'object',required:['content'],properties:{content:{type:'string'}},additionalProperties:false},execute:async()=>({content:'ok'})})
  .register({name:'search_web',description:'Search public web',risk:'read',capabilities:['web.search'],effects:['network.read'],execute:async()=>({})});
 const all=registry.listForModel();
 assert.equal(all.length,2);
 assert.equal(all.find(tool=>tool.name==='read_project').version,'2.1.0');
 assert.deepEqual(all.find(tool=>tool.name==='read_project').capabilities,['workspace.read']);
 assert.equal(all.find(tool=>tool.name==='read_project').outputSchema.required[0],'content');
 assert.deepEqual(registry.listForModel({capabilities:['workspace.read']}).map(tool=>tool.name),['read_project']);
 assert.equal(Object.isFrozen(registry.get('read_project').capabilities),true);
});

test('registry rejects invalid capability, timeout and approval metadata',()=>{
 assert.throws(()=>new ToolRegistry().register({name:'bad_capability',description:'bad',risk:'read',capabilities:['../admin'],execute:async()=>({})}),/TOOL_METADATA_INVALID/);
 assert.throws(()=>new ToolRegistry().register({name:'bad_timeout',description:'bad',risk:'read',timeoutMs:1,execute:async()=>({})}),/TOOL_TIMEOUT_INVALID/);
 assert.throws(()=>new ToolRegistry().register({name:'bad_approval',description:'bad',risk:'read',approvalPolicy:'automatic',execute:async()=>({})}),/TOOL_APPROVAL_POLICY_INVALID/);
});

test('tool output schema mismatch becomes unknown and is never blindly re-executed',async()=>{
 let executions=0,turn=0;
 const registry=new ToolRegistry().register({
  name:'read_contract',description:'Return a typed result',risk:'read',
  outputSchema:{type:'object',properties:{value:{type:'string'}},required:['value'],additionalProperties:false},
  execute:async()=>{executions++;return {value:42};}
 });
 const model={complete:async()=>++turn===1
  ? {kind:'tool_calls',calls:[{name:'read_contract',arguments:{}}]}
  : {kind:'final',text:'The tool result did not match its declared contract.'}};
 const idempotency=memoryIdempotencyStore();
 const result=await runAgent({runId:'output-schema-reconcile',goal:'Read a typed result',model,registry,authorizeTool:allow,answerPolicy,idempotency,policy:runPolicy({maxSteps:2})});
 assert.equal(executions,1);
 assert.equal(result.status,'completed');
 assert.ok(result.receipts.some(receipt=>receipt.status==='unknown'&&receipt.output.error==='TOOL_OUTPUT_SCHEMA_INVALID'));
 assert.ok(result.receipts.some(receipt=>receipt.output?.validation?.code==='TYPE_MISMATCH'));
});


test('explicit capability scope hides and blocks untagged or out-of-scope tools',async()=>{
 let executions=0,turn=0,modelTools;
 const registry=new ToolRegistry()
  .register({name:'allowed_read',description:'Read',risk:'read',capabilities:['workspace.read'],execute:async()=>({ok:true})})
  .register({name:'unscoped_read',description:'Legacy unscoped',risk:'read',execute:async()=>{executions++;return {ok:true};}});
 const model={complete:async({tools})=>{
  modelTools=tools;turn++;
  return turn===1?{kind:'tool_calls',calls:[{name:'unscoped_read',arguments:{}}]}:{kind:'final',text:'Unscoped tool was blocked.'};
 }};
 const result=await runAgent({runId:'capability-scope',goal:'Read safely',model,registry,authorizeTool:allow,answerPolicy,toolCapabilities:['workspace.read']});
 assert.deepEqual(modelTools.map(tool=>tool.name),['allowed_read']);
 assert.equal(executions,0);
 assert.ok(result.receipts.some(receipt=>receipt.status==='blocked'));
});

test('tool authorization receives the immutable declared capability and effect contract',async()=>{
 let authorization;
 const registry=new ToolRegistry().register({
  name:'typed_reader',description:'Read typed data',risk:'read',version:'3.2.1',
  capabilities:['workspace.read'],effects:['workspace.read'],timeoutMs:1000,
  execute:async()=>({ok:true})
 });
 let turn=0;
 const model={complete:async()=>++turn===1
  ? {kind:'tool_calls',calls:[{name:'typed_reader',arguments:{}}]}
  : {kind:'final',text:'Read completed.'}};
 const result=await runAgent({
  runId:'tool-auth-metadata',goal:'Read typed data',model,registry,
  authorizeTool:async({tool})=>{authorization=tool;return {allowed:true};},
  answerPolicy
 });
 assert.equal(result.status,'completed');
 assert.deepEqual(authorization.capabilities,['workspace.read']);
 assert.deepEqual(authorization.effects,['workspace.read']);
 assert.equal(authorization.version,'3.2.1');
 assert.equal(authorization.timeoutMs,1000);
});


test('workspace revision participates in tool idempotency so a changed project rebuilds', async () => {
 let revision = 4, executions = 0;
 const idempotency = memoryIdempotencyStore();
 const registry = new ToolRegistry().register({
  name: 'project_build', description: 'Build the current project workspace', risk: 'write',
  execute: async () => ({ build: ++executions })
 });
 const model = { complete: async () => ({ kind: 'tool_calls', calls: [{ name: 'project_build', arguments: {} }] }) };
 const base = {
  runId: 'build-after-edit', goal: 'Build the current project', model, registry,
  authorizeTool: allow, answerPolicy, idempotency, getWorkspaceRevision: async () => revision,
  policy: runPolicy({ maxSteps: 1 })
 };
 await runAgent(base);
 revision = 5;
 const rebuilt = await runAgent(base);
 assert.equal(executions, 2, 'a new workspace revision must execute a fresh build');
 assert.ok(rebuilt.receipts.some(receipt => receipt.name === 'project_build' && receipt.status === 'ok'));
});

test('build reuse follows non-file inputs without replaying identical, unknown or invalid ones', async () => {
  let inputs = 'a'.repeat(64), executions = 0;
  const registry = new ToolRegistry().register({
    name: 'project_build', description: 'Build this project', risk: 'write',
    execute: async () => {
      executions++;
      if (executions === 2) throw new Error('TOOL_TIMEOUT_UNKNOWN');
      return { inputs };
    }
  });
  const base = {
    runId: 'binary-rebuild', goal: 'Build this project', registry, authorizeTool: allow, answerPolicy,
    model: { complete: async () => ({ kind: 'tool_calls', calls: [{ name: 'project_build', arguments: {} }] }) },
    idempotency: memoryIdempotencyStore(), getWorkspaceRevision: async () => 7,
    getToolInputDigest: async () => inputs, policy: runPolicy({ maxSteps: 1 })
  };
  const attempt = async () => (await runAgent(base)).receipts.find(row => row.name === 'project_build').status;
  assert.equal(await attempt(), 'ok');
  assert.equal(await attempt(), 'duplicate');
  inputs = 'b'.repeat(64);
  assert.equal(await attempt(), 'unknown');
  assert.equal(await attempt(), 'unknown');
  inputs = 'invalid';
  assert.equal(await attempt(), 'blocked');
  assert.equal(executions, 2);
});

test('an input-aware build never repeats a legacy interrupted action', async () => {
  let executions = 0;
  const registry = new ToolRegistry().register({
    name: 'project_build', description: 'Build this project', risk: 'write',
    execute: async () => { executions++; throw new Error('TOOL_TIMEOUT_UNKNOWN'); }
  });
  const base = {
    runId: 'legacy-interruption', goal: 'Build this project', registry, authorizeTool: allow, answerPolicy,
    model: { complete: async () => ({ kind: 'tool_calls', calls: [{ name: 'project_build', arguments: {} }] }) },
    idempotency: memoryIdempotencyStore(), getWorkspaceRevision: async () => 7, policy: runPolicy({ maxSteps: 1 })
  };
  await runAgent(base);
  const result = await runAgent({ ...base, getToolInputDigest: async () => 'f'.repeat(64) });
  assert.equal(executions, 1);
  assert.equal(result.receipts.find(row => row.name === 'project_build').status, 'unknown');
});

test('workspace-dependent tools fail closed when the current revision cannot be read', async () => {
 let executions = 0;
 const registry = new ToolRegistry().register({
  name: 'project_build', description: 'Build the current project workspace', risk: 'write',
  execute: async () => { executions++; return { ok: true }; }
 });
 const model = { complete: async () => ({ kind: 'tool_calls', calls: [{ name: 'project_build', arguments: {} }] }) };
 const result = await runAgent({
  runId: 'build-without-revision', goal: 'Build safely', model, registry,
  authorizeTool: allow, answerPolicy, getWorkspaceRevision: async () => { throw new Error('DO_UNAVAILABLE'); },
  policy: runPolicy({ maxSteps: 1 })
 });
 assert.equal(executions, 0);
 assert.ok(result.receipts.some(receipt => receipt.name === 'project_build' && receipt.status === 'blocked' &&
  receipt.output.reason === 'WORKSPACE_REVISION_UNAVAILABLE'));
});

test('a streaming model may outlive the idle limit while a silent one is cut at it',async()=>{
 const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const streaming={complete:async({onEvent})=>{for(let i=0;i<8;i++){await sleep(25);onEvent?.({type:'stream_activity'});}return {kind:'final',text:'klart',telemetry:{durationMs:200}};}};
 const policy=runPolicy({maxRunMs:5000,modelTimeoutMs:2000,modelIdleTimeoutMs:80,maxModelRetries:0});
 const ok=await runAgent({runId:'idle-stream',goal:'g',model:streaming,registry:new ToolRegistry(),authorizeTool:allow,answerPolicy,policy});
 assert.equal(ok.status,'completed');
 const startedAt=Date.now();
 const silent={complete:async({signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new Error('aborted'))))};
 const cut=await runAgent({runId:'idle-silent',goal:'g',model:silent,registry:new ToolRegistry(),authorizeTool:allow,answerPolicy,policy});
 assert.equal(cut.status,'failed');
 assert.equal(cut.reason,'MODEL_TIMEOUT');
 assert.ok(Date.now()-startedAt<1000,'silent stream is cut by the idle limit, not the hard cap');
});


test('agent resumes from the last durable step checkpoint without replaying committed tools', async () => {
 const { memoryJournalStore } = await import('../src/core/journal.mjs');
 const checkpointRows = new Map();
 const checkpointStore = {
  async get({runId}) { const row=checkpointRows.get(runId); return row?structuredClone(row):null; },
  async save({runId,expectedVersion=0,checkpoint}) {
   const prior=checkpointRows.get(runId),version=prior?.version??0;
   if(version!==expectedVersion)return {saved:false,reason:'AGENT_CHECKPOINT_VERSION_CONFLICT',version};
   checkpointRows.set(runId,{version:version+1,checkpoint:structuredClone(checkpoint)});
   return {saved:true,version:version+1};
  },
  async clear({runId,expectedVersion}) {
   const prior=checkpointRows.get(runId);
   if(!prior||(expectedVersion!==undefined&&prior.version!==expectedVersion))return {cleared:false};
   checkpointRows.delete(runId);return {cleared:true};
  }
 };
 const journal = new RunJournal({runId:'checkpoint-resume',store:memoryJournalStore()});
 const idempotency = memoryIdempotencyStore();
 let executions=0, firstCalls=0, secondMessages=null;
 const registry = new ToolRegistry().register({
  name:'read_checkpoint_data',description:'Read checkpoint test data',risk:'read',
  execute:async()=>{executions++;return {value:'persisted output'};}
 });
 const firstModel = {complete:async()=>{firstCalls++;return {kind:'tool_calls',calls:[{id:'checkpoint-tool-1',name:'read_checkpoint_data',arguments:{key:'one'}}]};}};
 const first = await runAgent({
  runId:'checkpoint-resume',goal:'Resume from the safe checkpoint',model:firstModel,registry,
  authorizeTool:allow,answerPolicy,journal,idempotency,checkpointStore,
  policy:runPolicy({maxSteps:1})
 });
 assert.equal(first.status,'blocked');
 assert.equal(first.reason,'STEP_BUDGET');
 assert.equal(executions,1);
 assert.equal(checkpointRows.get('checkpoint-resume').checkpoint.nextStep,2);
 const secondModel = {complete:async({messages})=>{
  secondMessages=structuredClone(messages);
  return {kind:'final',text:'Continued from the checkpoint.'};
 }};
 const second = await runAgent({
  runId:'checkpoint-resume',goal:'Resume from the safe checkpoint',model:secondModel,registry,
  authorizeTool:allow,answerPolicy,journal,idempotency,checkpointStore,
  policy:runPolicy({maxSteps:3})
 });
 assert.equal(second.status,'completed');
 assert.equal(second.answer,'Continued from the checkpoint.');
 assert.equal(executions,1,'committed side effects are not executed again');
 assert.equal(firstCalls,1);
 assert.ok(secondMessages.some(message=>message.role==='tool'&&message.toolCallId==='checkpoint-tool-1'&&/persisted output/.test(JSON.stringify(message.content))));
 assert.equal(secondMessages.filter(message=>message.role==='user'&&message.content==='Resume from the safe checkpoint').length,1);
 assert.equal(checkpointRows.has('checkpoint-resume'),false,'a completed run releases its checkpoint storage');
});

test('agent checkpoint refuses a different goal instead of restoring unrelated work', async () => {
 const checkpointStore = {
  async get(){return {version:1,checkpoint:{
   schema:'nyaninja/agent-checkpoint/v1',runId:'checkpoint-mismatch',sequence:1,nextStep:2,
   goalDigest:'0'.repeat(64),messages:[],baseMessages:[],mission:null
  }};},
  async save(){throw new Error('must not save');},
  async clear(){return {cleared:false};}
 };
 await assert.rejects(()=>runAgent({
  runId:'checkpoint-mismatch',goal:'A different task',model:{complete:async()=>({kind:'final',text:'no'})},
  registry:new ToolRegistry(),authorizeTool:allow,answerPolicy,checkpointStore
 }),/AGENT_CHECKPOINT_CONTEXT_MISMATCH/);
});


test('a checkpoint from before the project changed is not resumed: the run starts over from the request, told why, and the stale checkpoint is removed', async () => {
 const cleared=[];const events=[];let seen=null;
 const checkpointStore = {
  async get(){return {version:2,checkpoint:{
   schema:'nyaninja/agent-checkpoint/v1',runId:'checkpoint-workspace',sequence:2,nextStep:3,
   goalDigest:createHash('sha256').update('Keep the same workspace').digest('hex'),
   workspaceRevision:4,messages:[{role:'user',content:'Keep the same workspace'},{role:'assistant',content:'STALE REASONING'}],
   baseMessages:[{role:'user',content:'Keep the same workspace'}],mission:null
  }};},
  async save(){return {saved:true,version:1};},
  async clear(input){cleared.push(input);return {cleared:true};}
 };
 const result=await runAgent({
  runId:'checkpoint-workspace',goal:'Keep the same workspace',
  model:{complete:async input=>{seen=input.messages;return {kind:'final',text:'Checked the project and finished.'};}},registry:new ToolRegistry(),
  authorizeTool:allow,answerPolicy,checkpointStore,onEvent:event=>events.push(event),
  getWorkspaceRevision:async()=>5
 });
 assert.equal(result.status,'completed');
 assert.deepEqual(cleared[0],{runId:'checkpoint-workspace',expectedVersion:2});
 assert.equal(JSON.stringify(seen).includes('STALE REASONING'),false,'the stale reasoning is not replayed');
 assert.ok(seen.some(message=>message.role==='system'&&/RESUMED AFTER AN INTERRUPTION/.test(message.content)&&/revision 4 → 5/.test(message.content)));
 assert.ok(events.some(event=>event.type==='agent.checkpoint_stale'&&event.checkpointRevision===4&&event.currentRevision===5));
});

test('checkpoints leave out screenshots and shrink step by step until they fit; a too-large one never leaves an old one behind', async () => {
 const saves=[];const cleared=[];let version=0;
 const shot={type:'input_image',image_url:'data:image/jpeg;base64,'+'A'.repeat(300_000)};
 const checkpointStore={
  async get(){return null;},
  async save({checkpoint}){
   const size=JSON.stringify(checkpoint).length;saves.push(size);
   if(size>192*1024)throw new Error('AGENT_CHECKPOINT_VALUE_TOO_LARGE');
   return {saved:true,version:++version};
  },
  async clear(input){cleared.push(input);return {cleared:true};}
 };
 const registry=new ToolRegistry().register({name:'look',description:'Look',risk:'read',inputSchema:{type:'object',properties:{},additionalProperties:false},
  execute:async()=>({ok:true}),toModelOutput:()=>[{type:'input_text',text:'seen'},shot]});
 let turn=0;
 const result=await runAgent({runId:'checkpoint-images',goal:'Look twice',registry,authorizeTool:allow,answerPolicy,checkpointStore,
  model:{complete:async()=>++turn<=2?{kind:'tool_calls',calls:[{id:'l'+turn,name:'look',arguments:{}}]}:{kind:'final',text:'Looked twice.'}},
  policy:runPolicy({maxSteps:5})});
 assert.equal(result.status,'completed');
 assert.ok(saves.length>=2&&saves.every(size=>size<20_000),'screenshots never reach the checkpoint: '+saves.join(','));
 // A checkpoint that cannot fit even when fully shrunk removes the previous one instead of leaving it to be resumed.
 const huge='x'.repeat(250_000);
 const store2={...checkpointStore,async save({checkpoint}){if(JSON.stringify(checkpoint).length>192*1024)throw new Error('AGENT_CHECKPOINT_VALUE_TOO_LARGE');return {saved:true,version:++version};}};
 const events=[];let turn2=0;
 const registry2=new ToolRegistry().register({name:'big',description:'Big',risk:'read',inputSchema:{type:'object',properties:{},additionalProperties:false},execute:async()=>({ok:true})});
 await runAgent({runId:'checkpoint-huge',goal:'Huge',registry:registry2,authorizeTool:allow,answerPolicy,checkpointStore:store2,onEvent:event=>events.push(event),
  history:[{role:'user',content:huge}],
  model:{complete:async()=>++turn2===1?{kind:'tool_calls',calls:[{id:'b1',name:'big',arguments:{}}]}:{kind:'final',text:'Done.'}},policy:runPolicy({maxSteps:4})});
 assert.ok(events.some(event=>event.type==='agent.checkpoint_unavailable'));
 const long=checkpointMessages(Array.from({length:400},(_,i)=>({role:i%2?'tool':'assistant',content:'m'+i})),0,{base:[{role:'user',content:'goal'}],mission:null});
 assert.ok(long.length<=240);
 assert.equal(long[0].content,'goal');
 assert.equal(long[2].role,'assistant','the kept tail starts at an assistant turn');
 const compacted=checkpointMessages(Array.from({length:400},(_,i)=>({role:i%2?'tool':'assistant',content:'m'+i})),0,{
  base:[{role:'user',content:'goal'}],
  mission:{goal:'Repair cause',plan:[],findings:[],nextStep:'',updates:0},
  receipts:[],
  priorReceipts:[{id:'old:r1',priorRunId:'old',historical:true,kind:'tool',name:'workspace_read_file',status:'ok',input:{path:'src/cause.mjs'},output:{path:'src/cause.mjs',sha256:'a'.repeat(64),content:'broken',workspaceRevision:2}}],
  workspaceRevision:2
 });
 const brief=compacted.find(message=>typeof message.content==='string'&&message.content.startsWith('MISSION BRIEF'));
 assert.match(brief.content,/src\/cause.mjs/);
 assert.match(brief.content,/OBSERVATION WORKING SET/);
 const visual=checkpointMessages([{
  role:'tool', name:'application_visual_observe',
  content:[{type:'input_text',text:'View front SHA-256 '+'a'.repeat(64)},{type:'input_image',image_url:'data:image/png;base64,AAAA'}]
 }],0);
 assert.equal(visual[0].content.some(part=>part.type==='input_image'), false);
 assert.match(visual[0].content.find(part=>part.type==='input_text'&&/checkpoint/.test(part.text)).text, /application_visual_observe/);
});

test('oversized checkpoint context disables recovery without falsely failing the live run', async () => {
 let turn=0,executions=0;
 const events=[];
 const checkpointStore = {
  async get(){return null;},
  async save(){throw new Error('AGENT_CHECKPOINT_VALUE_TOO_LARGE');},
  async clear(){return {cleared:false};}
 };
 const registry = new ToolRegistry().register({
  name:'read_large_context',description:'Read data',risk:'read',
  execute:async()=>{executions++;return {ok:true};}
 });
 const model = {complete:async()=>++turn===1
  ? {kind:'tool_calls',calls:[{name:'read_large_context',arguments:{}}]}
  : {kind:'final',text:'Finished with a live-only continuation.'}};
 const result=await runAgent({
  runId:'checkpoint-oversized',goal:'Continue even when checkpoint is too large',
  model,registry,authorizeTool:allow,answerPolicy,checkpointStore,
  onEvent:event=>events.push(event),policy:runPolicy({maxSteps:3})
 });
 assert.equal(result.status,'completed');
 assert.equal(executions,1);
 assert.ok(events.some(event=>event.type==='agent.checkpoint_unavailable'&&event.reason==='CHECKPOINT_PAYLOAD_TOO_LARGE'));
});

test('finish guard sends the model back to work a bounded number of times',async()=>{
 const events=[];let turn=0;const seen=[];
 const model={complete:async({messages}={})=>{turn++;seen.push(JSON.stringify(messages??[]));return {kind:'final',text:'Done '+turn};}};
 let guardCalls=0;
 const finishGuard=()=>{guardCalls++;return {reason:'GAME_NEVER_BUILT',message:'Build first.'};};
 const result=await runAgent({runId:'finish-guard',goal:'Make a game',model,registry:new ToolRegistry(),authorizeTool:allow,answerPolicy,finishGuard,maxFinishGuardContinuations:2,onEvent:event=>events.push(event)});
 assert.equal(result.status,'blocked');
 assert.equal(guardCalls,2);
 assert.equal(turn,2);
 assert.equal(events.filter(event=>event.type==='agent.finish_guard').length,2);
 assert.ok(result.receipts.some(receipt=>receipt.kind==='finish_guard'||receipt.name==='finish_guard'));
 assert.equal(result.receipts.find(receipt=>receipt.name==='finish_guard'&&receipt.status==='blocked')?.output?.repeatedWithoutEvidence,true);
});

test('an unchanged finish-guard blocker does not spend another model call',async()=>{
 let turn=0;
 const model={complete:async()=>{turn++;return {kind:'final',text:'Done '+turn};}};
 const finishGuard=()=>({reason:'GAME_NEVER_BUILT',message:'Build first.'});
 const result=await runAgent({runId:'finish-guard-repeat',goal:'Make a game',model,registry:new ToolRegistry(),authorizeTool:allow,answerPolicy,finishGuard,maxFinishGuardContinuations:2,policy:runPolicy({maxSteps:4})});
 assert.equal(result.status,'blocked');
 assert.equal(turn,2);
});

test('too many tool calls in one step is recovered instead of ending the run',async()=>{
 let turn=0;const ran=[];
 const registry=new ToolRegistry().register({name:'note',description:'Write a note',risk:'read',execute:async({n})=>{ran.push(n);return {ok:true};}});
 const model={complete:async()=>{turn++;
  if(turn===1)return {kind:'tool_calls',calls:Array.from({length:9},(_,i)=>({id:'c'+i,name:'note',arguments:{n:i}}))};
  if(turn===2)return {kind:'tool_calls',calls:[{id:'d1',name:'note',arguments:{n:1}}]};
  return {kind:'final',text:'Klart.'};}};
 const result=await runAgent({runId:'too-many-calls',goal:'Write notes',model,registry,authorizeTool:allow,answerPolicy});
 assert.equal(result.status,'completed');
 assert.deepEqual(ran,[1]);
 assert.ok(result.receipts.some(r=>r.name==='protocol'&&r.status==='recovered'));
});


test('agent exposes the committed Mission DAG only with trusted executor and independent verifier bindings',async()=>{
 const seen=[];
 const registry=new ToolRegistry()
  .register({name:'mission_commit_plan',description:'Commit a bounded Mission plan',risk:'write',capabilities:['mission.plan.commit'],inputSchema:{type:'object',properties:{plan:{type:'object'}},required:['plan'],additionalProperties:false},execute:async()=>({created:true})})
  .register({name:'mission_execute_committed',description:'Execute the committed Mission plan',risk:'write',capabilities:['mission.execute'],inputSchema:{type:'object',properties:{},additionalProperties:false},execute:async()=>({status:'completed'})});
 const model={complete:async input=>{seen.push({messages:structuredClone(input.messages)});return {kind:'final',text:'I inspected the available execution path.'};}};
 const result=await runAgent({
  runId:'mission-dag-guidance',goal:'Implement a multi-stage feature',model,registry,authorizeTool:allow,answerPolicy,
  missionMemory:true,
  missionIdentity:{projectId:'project-1',missionId:'mission-1'},
  missionExecutionCatalog:[{
   capabilityId:'workspace.edit',capabilityVersion:'1.0.0',toolName:'workspace_write_file',toolVersion:'1.0.0',
   risk:'write',description:'Write one project file',
   inputSchema:{type:'object',properties:{path:{type:'string'},content:{type:'string'}},required:['path','content']},
   verifierToolName:'workspace_verify_file',verifierToolVersion:'1.0.0'
  }],
  toolCapabilities:['mission.plan.commit','mission.execute']
 });
 assert.equal(result.status,'completed');
 const guidance=seen[0].messages.find(message=>message.role==='system'&&message.content.startsWith('MISSION DAG EXECUTION CONTEXT'));
 assert.ok(guidance);
 assert.match(guidance.content,/"projectId":"project-1"/);
 assert.match(guidance.content,/"missionId":"mission-1"/);
 assert.match(guidance.content,/"id":"workspace.edit"/);
 assert.match(guidance.content,/independentVerifier/);
 assert.match(guidance.content,/inputBindings/);
 assert.match(guidance.content,/RFC 6901 JSON Pointer/);
 assert.match(guidance.content,/digest-matching dependency results/);
 assert.match(guidance.content,/mission_commit_plan/);
 assert.match(guidance.content,/mission_execute_committed/);
});

test('agent does not advertise Mission DAG execution when trusted bindings are unavailable',async()=>{
 let received;
 const registry=new ToolRegistry();
 const model={complete:async input=>{received=input;return {kind:'final',text:'Ordinary task completed.'};}};
 const result=await runAgent({
  runId:'mission-dag-unavailable',goal:'Answer a small question',model,registry,authorizeTool:allow,answerPolicy,
  missionMemory:true,
  missionIdentity:{projectId:'project-1',missionId:'mission-1'},
  missionExecutionCatalog:[{capabilityId:'x',capabilityVersion:'1',toolName:'write',verifierToolName:'verify',inputSchema:{type:'object'}}],
  toolCapabilities:[]
 });
 assert.equal(result.status,'completed');
 assert.equal(received.messages.some(message=>message.role==='system'&&message.content.startsWith('MISSION DAG EXECUTION CONTEXT')),false);
});


test('active run time freezes at owner approval and resumes from the same durable checkpoint',async()=>{
 let clock=10_000,modelCalls=0,executions=0;
 const checkpointRows=new Map();
 const checkpointStore={
  async get({runId}){const row=checkpointRows.get(runId);return row?structuredClone(row):null;},
  async save({runId,expectedVersion=0,checkpoint}){const prior=checkpointRows.get(runId);const version=prior?.version??0;if(version!==expectedVersion)return {saved:false,reason:'AGENT_CHECKPOINT_VERSION_CONFLICT',version};checkpointRows.set(runId,{version:version+1,checkpoint:structuredClone(checkpoint)});return {saved:true,version:version+1};},
  async clear({runId,expectedVersion}){const prior=checkpointRows.get(runId);if(!prior||prior.version!==expectedVersion)return {cleared:false};checkpointRows.delete(runId);return {cleared:true};}
 };
 const registry=new ToolRegistry().register({name:'owner_gate',description:'Wait for owner approval',risk:'external',execute:async()=>{executions++;return {ok:true};}});
 const model={complete:async()=>{modelCalls++;if(modelCalls===1){clock+=40;return {kind:'tool_calls',calls:[{id:'owner-1',name:'owner_gate',arguments:{}}]};}return {kind:'final',text:'Continued after owner handoff.'};}};
 const first=await runAgent({runId:'handoff-run',checkpointKey:'handoff-run',goal:'Continue after owner approval',model,registry,authorizeTool:allow,answerPolicy,checkpointStore,now:()=>clock,policy:runPolicy({maxRunMs:100})});
 assert.equal(first.status,'awaiting_approval');
 assert.equal(first.remainingActiveMs,60);
 assert.equal(first.checkpointSaved,true);
 assert.equal(executions,0);
 assert.equal(checkpointRows.get('handoff-run').checkpoint.remainingActiveMs,60);
 // A long wait for the owner must not consume the agent's active budget.
 clock+=24*60*60*1000;
 const second=await runAgent({runId:'handoff-run',checkpointKey:'handoff-run',goal:'Continue after owner approval',model,registry,authorizeTool:allow,answerPolicy,checkpointStore,now:()=>clock,policy:runPolicy({maxRunMs:100})});
 assert.equal(second.status,'completed');
 assert.equal(second.answer,'Continued after owner handoff.');
 assert.equal(executions,0);
});


test('browser run cost survives owner handoff and still enforces the per-run ceiling',async()=>{
 let modelCalls=0;
 const checkpointRows=new Map();
 const checkpointStore={
  async get({runId}){const row=checkpointRows.get(runId);return row?structuredClone(row):null;},
  async save({runId,expectedVersion=0,checkpoint}){const prior=checkpointRows.get(runId);const version=prior?.version??0;if(version!==expectedVersion)return {saved:false,reason:'AGENT_CHECKPOINT_VERSION_CONFLICT',version};checkpointRows.set(runId,{version:version+1,checkpoint:structuredClone(checkpoint)});return {saved:true,version:version+1};},
  async clear({runId,expectedVersion}){const prior=checkpointRows.get(runId);if(!prior||prior.version!==expectedVersion)return {cleared:false};checkpointRows.delete(runId);return {cleared:true};}
 };
 const registry=new ToolRegistry()
  .register({name:'owner_gate',description:'Wait for owner approval',risk:'external',execute:async()=>({ok:true})})
  .register({name:'read_probe',description:'Read one probe',risk:'read',execute:async()=>({value:'observed'})});
 const model={complete:async()=>{
  modelCalls++;
  if(modelCalls===1)return {kind:'tool_calls',calls:[{id:'owner-1',name:'owner_gate',arguments:{}}],telemetry:{costUsd:1.5,costSource:'provider'}};
  if(modelCalls===2)return {kind:'tool_calls',calls:[{id:'probe-1',name:'read_probe',arguments:{}}],telemetry:{costUsd:0.6,costSource:'provider'}};
  return {kind:'final',text:'This extra model call must not run after the restored cost ceiling.',telemetry:{costUsd:0.1,costSource:'provider'}};
 }};
 const first=await runAgent({runId:'cost-handoff-run',checkpointKey:'cost-handoff-run',goal:'Continue after owner approval',model,registry,authorizeTool:allow,answerPolicy,checkpointStore,policy:runPolicy({maxSteps:6,maxRunCostUsd:2})});
 assert.equal(first.status,'awaiting_approval');
 assert.equal(checkpointRows.get('cost-handoff-run').checkpoint.runCostUsd,1.5);
 const second=await runAgent({runId:'cost-handoff-run',checkpointKey:'cost-handoff-run',goal:'Continue after owner approval',model,registry,authorizeTool:allow,answerPolicy,checkpointStore,policy:runPolicy({maxSteps:6,maxRunCostUsd:2})});
 assert.equal(second.status,'blocked');
 assert.equal(second.reason,'COST_CEILING_EXCEEDED');
 assert.equal(modelCalls,2);
});

test('browser owner handoff freezes active budget while the bounded owner wait is in progress',async()=>{
 let clock=50_000,modelCalls=0,waitCalls=0;
 const events=[];
 const registry=new ToolRegistry().register({
  name:'browser_handoff',description:'Wait for the owner to finish browser login',risk:'read',
  pauseRunBudget:true,timeoutMs:300_000,idempotency:'per_call',
  execute:async()=>{waitCalls++;await new Promise(resolve=>setTimeout(resolve,25));clock+=24*60*60*1000;return {status:'released'};}
 });
 const model={complete:async()=>{modelCalls++;if(modelCalls===1){clock+=40;return {kind:'tool_calls',calls:[{id:'login-handoff',name:'browser_handoff',arguments:{}}]};}return {kind:'final',text:'Login completed; continuing in the same mission.'};}};
 const result=await runAgent({
  runId:'browser-handoff-budget',goal:'Continue after browser login',model,registry,
  authorizeTool:allow,answerPolicy,now:()=>clock,policy:runPolicy({maxRunMs:100,toolTimeoutMs:5}),
  onEvent:event=>events.push(event)
 });
 assert.equal(result.status,'completed');
 assert.equal(result.answer,'Login completed; continuing in the same mission.');
 assert.equal(waitCalls,1);
 assert.equal(modelCalls,2);
 assert.ok(events.some(event=>event.type==='agent.active_budget_paused'&&event.tool==='browser_handoff'));
 const resumed=events.find(event=>event.type==='agent.active_budget_resumed'&&event.tool==='browser_handoff');
 assert.ok(resumed);
 assert.equal(resumed.pausedMs,24*60*60*1000);
 assert.equal(resumed.remainingActiveMs,60);
});

test('a still-waiting browser handoff stays in the same run instead of becoming a finished answer',async()=>{
 let modelCalls=0,waitCalls=0;
 const events=[];
 const registry=new ToolRegistry().register({
  name:'browser_handoff',description:'Wait for the owner to finish browser login',risk:'read',
  pauseRunBudget:true,timeoutMs:300_000,idempotency:'per_call',
  execute:async()=>{
   waitCalls++;
   return waitCalls===1
    ?{status:'still_waiting',handoffId:'handoff_0123456789abcdef0123456789abcdef',handoffRequired:true}
    :{status:'released',handoffId:'handoff_0123456789abcdef0123456789abcdef',ownerMessage:'Klar'};
  }
 });
 const model={complete:async()=>{
  modelCalls++;
  if(modelCalls===1)return {kind:'tool_calls',calls:[{id:'login-handoff',name:'browser_handoff',arguments:{reason:'Logga in'}}]};
  if(waitCalls<2)return {kind:'final',text:'Du är inloggad och allt är klart.'};
  return {kind:'final',text:'Jag tar vid i samma webbläsarsession.'};
 }};
 const result=await runAgent({
  runId:'browser-handoff-still-waiting',goal:'Logga in och fortsätt',model,registry,
  authorizeTool:allow,answerPolicy,policy:runPolicy({maxSteps:6,maxToolCalls:6}),
  onEvent:event=>events.push(event)
 });
 assert.equal(waitCalls,2);
 assert.equal(modelCalls,3);
 assert.equal(result.status,'completed');
 assert.equal(result.answer,'Jag tar vid i samma webbläsarsession.');
 assert.ok(events.some(event=>event.type==='agent.browser_handoff_continue'));
});

test('only serial read tools may pause the active run budget',()=>{
 assert.throws(()=>new ToolRegistry().register({
  name:'unsafe_budget_pause',description:'Unsafe',risk:'write',pauseRunBudget:true,execute:async()=>({})
 }),/TOOL_BUDGET_PAUSE_REQUIRES_SERIAL_READ/);
});

test('screenshots count as a bounded image cost: the model sees each new screenshot and old ones retire',async()=>{
 const shot='A'.repeat(260_000);
 const registry=new ToolRegistry().register({name:'browser_snapshot',description:'Observe the page',risk:'read',inputSchema:{type:'object',properties:{},additionalProperties:false},
  execute:async()=>({status:'ok'}),toModelOutput:()=>[{type:'input_text',text:'snapshot ok'},{type:'input_image',image_url:'data:image/jpeg;base64,'+shot}]});
 const seen=[];let calls=0;
 const model={complete:async input=>{
  const tool=input.messages.filter(message=>message.role==='tool');
  seen.push({images:tool.flatMap(message=>Array.isArray(message.content)?message.content:[]).filter(part=>part?.type==='input_image').length,
   rebased:input.messages.some(message=>message.role==='system'&&/MISSION BRIEF/i.test(String(message.content)))});
  calls++;
  return calls<=6?{kind:'tool_calls',calls:[{id:'s'+calls,name:'browser_snapshot',arguments:{}}]}:{kind:'final',text:'Looked at the page six times.'};
 }};
 const result=await runAgent({runId:'vision-budget',goal:'Look at the page',model,registry,authorizeTool:allow,answerPolicy,missionMemory:true,
  history:[{role:'user',content:'earlier owner turn'}],policy:runPolicy({maxSteps:12,maxToolCalls:12,maxContextImages:3})});
 assert.equal(result.status,'completed');
 // Every call after a snapshot carries that snapshot; never more than the newest three; no compaction caused by base64 size.
 assert.deepEqual(seen.map(entry=>entry.images),[0,1,2,3,3,3,3]);
 assert.equal(seen.some(entry=>entry.rebased),false);
});

test('the owner voice note rides along with every call after the first and is never stored',async()=>{
 const seen=[];let turn=0;
 const registry=new ToolRegistry().register({name:'peek',description:'Read project metadata.',risk:'read',execute:async()=>({revision:1})});
 const model={complete:async({messages})=>{seen.push(messages.map(m=>m.content));return ++turn===1?{kind:'tool_calls',calls:[{id:'v-1',name:'peek',arguments:{}}]}:{kind:'final',text:'Klart.'};}};
 const result=await runAgent({runId:'voice-note',goal:'Kolla projektet',model,registry,authorizeTool:allow,answerPolicy,voiceNote:'OWNER VOICE: svenska'});
 assert.equal(result.status,'completed');
 assert.ok(!seen[0].includes('OWNER VOICE: svenska'),'the first call already has the owner message right there');
 assert.equal(seen[1].at(-1),'OWNER VOICE: svenska','later calls end with the note');
 assert.equal(seen[1].filter(content=>content==='OWNER VOICE: svenska').length,1,'the note is not accumulated in the transcript');
});


test('tool availability can be enabled after project inspection without rebuilding the registry', () => {
 const registry = new ToolRegistry().register({
  name: 'slot_specialist', description: 'Specialized slot-only tool.', risk: 'read',
  availability: false, execute: async () => ({ ok: true })
 });
 assert.equal(registry.listForModel().some(tool => tool.name === 'slot_specialist'), false);
 assert.ok(registry.get('slot_specialist'));
 registry.setAvailability('slot_specialist', true);
 assert.equal(registry.listForModel().some(tool => tool.name === 'slot_specialist'), true);
 registry.setAvailability('slot_specialist', false);
 assert.equal(registry.listForModel().some(tool => tool.name === 'slot_specialist'), false);
 assert.throws(() => registry.setAvailability('missing_tool', true), /TOOL_NOT_FOUND/);
});


test('project inspection can reveal a specialized tool for the next model step', async () => {
 const events=[]; let modelStep=0; let specialistRuns=0;
 const registry=new ToolRegistry();
 registry.register({
  name:'slot_specialist', description:'Use only after project inspection confirms this domain.',
  risk:'read', availability:false, execute:async()=>{specialistRuns++;return {ok:true};}
 });
 registry.register({
  name:'inspect_project', description:'Inspect project files and identify the project domain.',
  risk:'read', execute:async()=>{registry.setAvailability('slot_specialist',true);return {domain:'confirmed'};}
 });
 const model={complete:async({tools})=>{
  modelStep++;
  const names=tools.map(tool=>tool.name);
  if(modelStep===1){
   assert.ok(names.includes('inspect_project'));
   assert.ok(!names.includes('slot_specialist'));
   return {kind:'tool_calls',calls:[{id:'inspect-domain',name:'inspect_project',arguments:{}}]};
  }
  if(modelStep===2){
   assert.ok(names.includes('slot_specialist'));
   return {kind:'tool_calls',calls:[{id:'use-specialist',name:'slot_specialist',arguments:{}}]};
  }
  return {kind:'final',text:'Specialist used after confirmed inspection.'};
 }};
 const result=await runAgent({runId:'inspection-specialist',goal:'Inspect then use a domain specialist',model,registry,authorizeTool:allow,answerPolicy,onEvent:event=>events.push(event)});
 assert.equal(result.status,'completed');
 assert.equal(specialistRuns,1);
});


test('legacy checkpoint without integrity digest is cleared before a fresh safe continuation', async () => {
 const cleared=[];const events=[];let seen=null;let saves=0;
 const checkpointStore={
  async get(){return {version:4,integrity:'legacy_unverified',checkpoint:{
   schema:'nyaninja/agent-checkpoint/v1',
   runId:'legacy-resume',sequence:3,nextStep:4,
   goalDigest:createHash('sha256').update('Continue the project safely').digest('hex'),
   messages:[{role:'user',content:'Continue the project safely'},{role:'assistant',content:'UNVERIFIED OLD REASONING'}],
   baseMessages:[{role:'user',content:'Continue the project safely'}],
   mission:null,remainingActiveMs:1
  }};},
  async clear(input){cleared.push(input);return {cleared:true};},
  async save(){saves++;return {saved:true,version:5};}
 };
 const result=await runAgent({
  runId:'legacy-resume',goal:'Continue the project safely',
  model:{complete:async input=>{seen=structuredClone(input.messages);return {kind:'final',text:'I inspected the current state and continued safely.'};}},
  registry:new ToolRegistry(),authorizeTool:allow,answerPolicy,checkpointStore,
  onEvent:event=>events.push(event)
 });
 assert.equal(result.status,'completed');
 assert.deepEqual(cleared,[{runId:'legacy-resume',expectedVersion:4}]);
 assert.equal(JSON.stringify(seen).includes('UNVERIFIED OLD REASONING'),false);
 assert.ok(seen.some(message=>message.role==='system'&&/could not be integrity-verified/.test(message.content)));
 assert.ok(events.some(event=>event.type==='agent.checkpoint_untrusted'&&event.reason==='LEGACY_CHECKPOINT_WITHOUT_INTEGRITY_DIGEST'));
 assert.equal(saves,0);
});

test('legacy checkpoint cleanup conflict fails closed before model or tools execute', async () => {
 let modelCalls=0;
 const checkpointStore={
  async get(){return {version:2,integrity:'legacy_unverified',checkpoint:{
   schema:'nyaninja/agent-checkpoint/v1',runId:'legacy-conflict',sequence:1,nextStep:2,
   goalDigest:createHash('sha256').update('Do not trust old state').digest('hex'),
   messages:[{role:'user',content:'Do not trust old state'}],baseMessages:[],mission:null
  }};},
  async clear(){return {cleared:false};},
  async save(){throw new Error('must not save');}
 };
 await assert.rejects(()=>runAgent({
  runId:'legacy-conflict',goal:'Do not trust old state',
  model:{complete:async()=>{modelCalls++;return {kind:'final',text:'unsafe'};}},
  registry:new ToolRegistry(),authorizeTool:allow,answerPolicy,checkpointStore
 }),/AGENT_CHECKPOINT_LEGACY_UNVERIFIED_CLEANUP_FAILED/);
 assert.equal(modelCalls,0);
});


test('GitHub authentication failure stops private work and returns a connection handoff',async()=>{
 const events=[];let modelCalls=0;
 const registry=new ToolRegistry().register({
  name:'github_probe',description:'Verify the connected GitHub account',risk:'read',
  capabilities:['github.connection.read'],effects:['network.read'],
  execute:async()=>{throw new Error('GITHUB_TOKEN_REAUTH_REQUIRED');}
 });
 const model={complete:async()=>{modelCalls++;return {kind:'tool_calls',calls:[{id:'github-auth-1',name:'github_probe',arguments:{}}]};}};
 const result=await runAgent({
  runId:'github-auth-handoff',goal:'Inspect private GitHub settings',model,registry,
  authorizeTool:allow,answerPolicy,toolCapabilities:['github.connection.read'],
  onEvent:event=>events.push(event)
 });
 assert.equal(result.status,'blocked');
 assert.equal(result.reason,'GITHUB_TOKEN_REAUTH_REQUIRED');
 assert.deepEqual(result.connectionHandoff,{provider:'github',action:'reconnect',reason:'GITHUB_TOKEN_REAUTH_REQUIRED',toolName:'github_probe'});
 assert.equal(modelCalls,1,'private work stops immediately instead of trying public search or another untrusted path');
 assert.ok(events.some(event=>event.type==='agent.connection_required'&&event.provider==='github'&&event.action==='reconnect'));
 assert.ok(result.receipts.some(receipt=>receipt.name==='github_probe'&&receipt.status==='failed'));
});

test('a missing GitHub connection does not stop public source inspection',async()=>{
 let modelCalls=0,publicReads=0;
 const registry=new ToolRegistry()
  .register({
   name:'github_connection_check',description:'Verify the connected GitHub account',risk:'read',
   capabilities:['github.connection.read'],effects:['network.read'],
   execute:async()=>{throw new Error('GITHUB_CONNECTION_NOT_FOUND');}
  })
  .register({
   name:'github_inspect_public_source',description:'Read confirmed-public GitHub source',risk:'read',
   capabilities:['github.repositories.read'],effects:['network.read'],
   execute:async()=>{publicReads++;return {status:'ok',repository:'Neuralwiz/nyaninja',commitSha:'a'.repeat(40),path:'README.md',content:'NyaNinja',verified:true};}
  });
 const model={complete:async()=>{
  modelCalls++;
  if(modelCalls===1)return {kind:'tool_calls',calls:[{id:'github-auth-1',name:'github_connection_check',arguments:{}}]};
  if(modelCalls===2)return {kind:'tool_calls',calls:[{id:'github-public-1',name:'github_inspect_public_source',arguments:{repository:'Neuralwiz/nyaninja',path:'README.md'}}]};
  return {kind:'final',text:'Public source is readable.'};
 }};
 const result=await runAgent({
  runId:'github-public-fallback',goal:'Inspect the public NyaNinja codebase',model,registry,
  authorizeTool:allow,answerPolicy,toolCapabilities:['github.connection.read','github.repositories.read']
 });
 assert.equal(result.status,'completed');
 assert.equal(publicReads,1);
 assert.equal(result.connectionHandoff,undefined);
});

test('blocked terminal runtime is diagnosed and the model receives only real alternatives',async()=>{
 const events=[];let calls=0,secondMessages=null,thirdMessages=null,terminalExecutions=0,alternativeExecutions=0;
 const registry=new ToolRegistry()
  .register({name:'terminal_exec',description:'Run shell commands',risk:'write',capabilities:['process.execute'],
   execute:async()=>{terminalExecutions++;throw new Error('SHELL_EXECUTION_BLOCKED');}})
  .register({name:'workspace_search',description:'Search the project workspace',risk:'read',capabilities:['workspace.read'],
   execute:async()=>{alternativeExecutions++;return {matches:[]};}});
 const model={complete:async({messages})=>{
  calls++;
  if(calls===1)return {kind:'tool_calls',calls:[{id:'blocked-shell',name:'terminal_exec',arguments:{command:'gh api repos/Neuralwiz/nyaninja'}}]};
  if(calls===2){secondMessages=structuredClone(messages);return {kind:'tool_calls',calls:[{id:'blocked-shell-retry',name:'terminal_exec',arguments:{command:'gh api repos/Neuralwiz/nyaninja'}}]};}
  if(calls===3){thirdMessages=structuredClone(messages);return {kind:'tool_calls',calls:[{id:'safe-alternative',name:'workspace_search',arguments:{query:'branch protection'}}]};}
  return {kind:'final',text:'The shell was unavailable; its retry was suppressed and I used the available workspace search instead.'};
 }};
 const result=await runAgent({
  runId:'shell-capability-fallback',goal:'Inspect the repository',model,registry,
  authorizeTool:allow,answerPolicy,toolCapabilities:['process.execute','workspace.read'],
  onEvent:event=>events.push(event)
 });
 assert.equal(result.status,'completed');
 assert.equal(terminalExecutions,1);
 assert.equal(alternativeExecutions,1);
 assert.ok(secondMessages.some(message=>message.role==='system'&&/Do not call the same unavailable or failed tool again/.test(message.content)));
 assert.ok(secondMessages.some(message=>message.role==='tool'&&message.name==='terminal_exec'&&/SHELL_EXECUTION_BLOCKED/.test(message.content)));
 assert.ok(thirdMessages.some(message=>message.role==='tool'&&message.name==='terminal_exec'&&/TOOL_RETRY_SUPPRESSED/.test(message.content)));
 assert.ok(events.some(event=>event.type==='agent.capability_unavailable'&&event.name==='terminal_exec'&&event.reason==='SHELL_EXECUTION_BLOCKED'));
 assert.ok(events.some(event=>event.type==='agent.tool_retry_suppressed'&&event.name==='terminal_exec'));
});

test('a capability that failed is removed from the next model tool catalog and runtime self-map',async()=>{
 const catalogs=[],runtimeMaps=[];let turn=0,executions=0;
 const registry=new ToolRegistry()
  .register({name:'terminal_exec',description:'Execute a terminal command',risk:'read',execute:async()=>{executions++;throw new Error('SHELL_EXECUTION_BLOCKED');}})
  .register({name:'web_read',description:'Read public web pages',risk:'read',execute:async()=>({ok:true})});
 const model={complete:async({tools,messages})=>{
  catalogs.push(tools.map(tool=>tool.name));
  runtimeMaps.push(messages.filter(message=>message.role==='system'&&message.content.startsWith('CURRENT RUNTIME TOOL MAP (per-call authoritative):')).map(message=>message.content));
  return ++turn===1
   ?{kind:'tool_calls',calls:[{id:'blocked-terminal',name:'terminal_exec',arguments:{command:'pwd'}}]}
   :{kind:'final',text:'I switched to the available web tool path.'};
 }};
 const result=await runAgent({runId:'suppressed-tool-catalog',goal:'Inspect the project',model,registry,authorizeTool:allow,answerPolicy});
 assert.equal(result.status,'completed');
 assert.equal(executions,1,'the unavailable tool executes only once');
 assert.ok(catalogs[0].includes('terminal_exec'));
 assert.ok(!catalogs[1].includes('terminal_exec'),'the blocked capability must no longer be offered');
 assert.ok(catalogs[1].includes('web_read'),'unrelated alternatives remain available');
 const readMap=content=>JSON.parse(content.slice('CURRENT RUNTIME TOOL MAP (per-call authoritative): '.length));
 assert.ok(readMap(runtimeMaps[0][0]).availableToolNames.includes('terminal_exec'),'the initial self-map matches the first offered catalog');
 assert.ok(!readMap(runtimeMaps[1].at(-1)).availableToolNames.includes('terminal_exec'),'the next self-map no longer offers the suppressed tool');
 assert.ok(readMap(runtimeMaps[1].at(-1)).suppressedTools.some(item=>item.name==='terminal_exec'&&item.reason==='SHELL_EXECUTION_BLOCKED'),'the self-map records the exact blocker');
 assert.ok(readMap(runtimeMaps[1].at(-1)).availableToolNames.includes('web_read'),'the self-map keeps unrelated available alternatives visible');
 assert.ok(result.receipts.some(receipt=>receipt.name==='terminal_exec'&&receipt.status==='failed'));
});


test('adaptive strategy ranks a safe registered alternative and journals the decision after a blocked tool', async () => {
  const registry = new ToolRegistry()
    .register({
      name: 'unavailable_shell', description: 'Execute a shell command', risk: 'write',
      capabilities: ['workspace.execute'], effects: ['workspace.mutate'],
      availability: false, availabilityReason: 'SHELL_EXECUTION_BLOCKED',
      execute: async () => { throw new Error('must not execute'); }
    })
    .register({
      name: 'workspace_inspect', description: 'Inspect the workspace without mutation', risk: 'read',
      capabilities: ['workspace.execute'], effects: ['workspace.mutate'],
      execute: async () => ({ files: 1 })
    });
  let calls = 0, learningQuery = null;
  const model = {
    complete: async () => ++calls === 1
      ? { kind: 'tool_calls', calls: [{ id: 'adaptive-1', name: 'unavailable_shell', arguments: { command: 'secret command' } }] }
      : { kind: 'final', text: 'I used the available read-only inspection path.' }
  };
  const result = await runAgent({
    runId: 'adaptive-recovery-run', goal: 'Inspect the workspace safely',
    model, registry, authorizeTool: allow, answerPolicy,
    missionIdentity: { projectId: 'project-adaptive', missionId: 'mission-adaptive' },
    toolCapabilities: ['workspace.execute'],
    findCausalLessons: async query => { learningQuery = query; return []; },
    policy: runPolicy({ maxSteps: 3 })
  });
  assert.equal(result.status, 'completed');
  assert.equal(learningQuery.projectId, 'project-adaptive');
  assert.equal(learningQuery.taskType, 'adaptive-tool-recovery:unavailable_shell');
  const blockedTool = result.receipts.find(receipt => receipt.name === 'unavailable_shell' && receipt.status === 'blocked');
  assert.equal(blockedTool?.output?.reason, 'SHELL_EXECUTION_BLOCKED', 'the trusted registry preserves the concrete runtime blocker');
  const decision = result.receipts.find(receipt => receipt.name === 'adaptive.strategy_decision');
  assert.ok(decision);
  assert.equal(decision.status, 'ok');
  assert.equal(decision.output.selected.toolName, 'workspace_inspect');
  assert.equal(decision.output.evidenceSemantics, 'tool_receipts_describe_tool_operations_not_goal_success');
  assert.ok(decision.output.decisionDigest);
  assert.equal(JSON.stringify(decision).includes('secret command'), false);
});

test('failed checks trigger advice and freeze inside a batch without inventing progress',async()=>{
 const registry=new ToolRegistry();
 let runs=0;
 for(const name of ['lint','inspect'])registry.register({
  name,description:name,risk:'read',capabilities:['project.read'],idempotency:'per_call',
  execute:async()=>{runs++;return {exitCode:1};}
 });
 const events=[];
 const result=await runAgent({
  runId:'batch-feedback',goal:'Check the project',registry,authorizeTool:allow,answerPolicy,
  now:()=>1000,policy:runPolicy({maxSteps:1,maxCallsPerStep:5}),
  model:{complete:async()=>({kind:'tool_calls',calls:Array.from({length:5},()=>({name:'lint',arguments:{}}))})},
  onEvent:event=>events.push(event)
 });
 assert.equal(runs,1);
 const checks=result.receipts.filter(r=>r.name==='lint');
 assert.equal(checks[0].status,'ok');
 assert.deepEqual(checks.slice(1).map(r=>r.output.reason),Array(4).fill('NEGATIVE_STRATEGY_DISPROVEN'));
 assert.equal(result.receipts.find(r=>r.name==='adaptive.strategy_decision').output.selected.toolName,'inspect');
 assert.equal(events.find(e=>e.type==='agent.progress').progressed,false);
 assert.equal(await result.journal.verify(),true);
});

test('revision drift discards old reasoning without replenishing spent steps or tool budget',async()=>{
 let stored=null,revision=1,reads=0,modelStep=null;
 const checkpointStore={
  get:async()=>stored,
  save:async({checkpoint})=>(stored={saved:true,version:1,checkpoint}),
  clear:async()=>{stored=null;return {cleared:true};}
 };
 const registry=new ToolRegistry().register({name:'read',description:'read',risk:'read',idempotency:'per_call',
  execute:async()=>({reads:++reads})});
 const input={runId:'revision-budget',goal:'Inspect',registry,authorizeTool:allow,answerPolicy,checkpointStore,
  getWorkspaceRevision:async()=>revision,model:{complete:async({step})=>{
   modelStep=step;return {kind:'tool_calls',calls:[{name:'read',arguments:{}}]};
  }}};
 await runAgent({...input,policy:runPolicy({maxSteps:1,maxToolCalls:1})});
 revision=null;
 assert.equal((await runAgent(input)).reason,'AGENT_CHECKPOINT_WORKSPACE_REVISION_UNAVAILABLE');
 assert.ok(stored);
 revision=2;
 for(let retry=0;retry<2;retry++){
  const result=await runAgent({...input,policy:runPolicy({maxSteps:3,maxToolCalls:1})});
  assert.equal(result.reason,'TOOL_CALL_BUDGET');
  assert.equal(modelStep,2);
  assert.equal(reads,1);
 }
});

test('finish verification allowance is spent once across an interruption',async()=>{
 let stored=null,checks=0;
 const checkpointStore={
  get:async()=>stored,
  save:async({checkpoint})=>(stored={saved:true,version:1,checkpoint}),
  clear:async()=>{stored=null;return {cleared:true};}
 };
 const input={runId:'finish-guard-resume',goal:'Check the change',registry:new ToolRegistry(),
  authorizeTool:allow,answerPolicy,checkpointStore,maxFinishGuardContinuations:1,
  finishGuard:async()=>{checks++;return {message:'Verify first'};}};
 const interrupted=await runAgent({...input,model:{complete:async({step})=>{
  if(step===2)throw new Error('PROVIDER_UNAVAILABLE');
  return {kind:'final',text:'Pending verification'};
 }}});
 assert.equal(interrupted.status,'failed');
 assert.equal(stored.checkpoint.finishGuardContinuations,1);
 const resumed=await runAgent({...input,model:{complete:async()=>({kind:'final',text:'Verification unavailable'})}});
 assert.equal(resumed.status,'completed');
 assert.equal(checks,1);
});

test('tool budget exhaustion saves a complete batch checkpoint without dispatching excess calls',async()=>{
 let executed=0,saved=null;
 const registry=new ToolRegistry().register({name:'read_probe',description:'Read a probe',risk:'read',execute:async()=>({value:++executed})});
 const checkpointStore={async get(){return null;},async save({checkpoint}){saved=structuredClone(checkpoint);return {saved:true,version:1};},async clear(){return {cleared:true};}};
 const result=await runAgent({
  runId:'budget-batch-checkpoint',goal:'Read two probes',registry,authorizeTool:allow,answerPolicy,checkpointStore,
  policy:runPolicy({maxSteps:8,maxToolCalls:1}),
  model:{complete:async()=>({kind:'tool_calls',calls:[{id:'one',name:'read_probe',arguments:{}},{id:'two',name:'read_probe',arguments:{}}]})}
 });
 assert.equal(result.reason,'TOOL_CALL_BUDGET');
 assert.equal(executed,1);
 assert.ok(saved);
 assert.equal(result.checkpointSaved,true);
});

test('revision drift at resume remaps before planning with spent budget and current feedback',async()=>{
 const runId='remap-checkpoint',goal='Repair the utility';
 const journal=new RunJournal({runId});
 await journal.append({kind:'tool',name:'workspace_analyze_project',status:'ok',output:{revision:1}});
 const registry=new ToolRegistry().register({
  name:'workspace_analyze_project',description:'Inspect workspace',risk:'read',execute:async()=>({revision:2,entry:'new.mjs'})
 });
 let saved,seen;
 const checkpointStore={
  async get(){return {version:1,checkpoint:{runId,sequence:1,nextStep:2,toolCalls:1,workspaceRevision:1,
   goalDigest:createHash('sha256').update(goal).digest('hex'),messages:[{role:'user',content:'stale source'}],baseMessages:[]}};},
  async save({checkpoint}){saved=checkpoint;return {saved:true,version:2};},
  async clear(){return {cleared:true};}
 };
 const result=await runAgent({runId,goal,journal,registry,authorizeTool:allow,answerPolicy,checkpointStore,
  initialInspection:'workspace_analyze_project',getWorkspaceRevision:async()=>2,
  projectFeedback:(rows,revision)=>({revision,readCount:rows.filter(r=>r.kind==='tool').length}),
  model:{complete:async({messages})=>{seen=JSON.stringify(messages);return {kind:'final',text:'Done.'};}}});
 assert.equal(result.status,'completed');
 assert.equal(saved.toolCalls,2);
 assert.match(seen,/new\.mjs/);
 assert.match(seen,/CURRENT PROJECT EVIDENCE.*readCount/);
 assert.doesNotMatch(seen,/stale source/);
});

test('cost ceiling is a terminal budget block and never retries paid model work', async () => {
  const events = [];
  let calls = 0;
  const model = { complete: async () => { calls++; const error = new Error('COST_CEILING_EXCEEDED'); error.code = 'COST_CEILING_EXCEEDED'; throw error; } };
  const result = await runAgent({
    runId: 'run-cost-ceiling-block',
    goal: 'Preserve completed research when the spend ceiling is reached',
    model, registry: new ToolRegistry(), authorizeTool: allow, answerPolicy,
    policy: runPolicy({ maxModelRetries: 3, retryBaseDelayMs: 1 }),
    onEvent: event => events.push(event)
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'COST_CEILING_EXCEEDED');
  assert.equal(calls, 1);
  assert.ok(events.some(event => event.type === 'agent.run_budget_exhausted' && event.reason === 'COST_CEILING_EXCEEDED'));
  assert.equal(events.some(event => event.type === 'agent.model_retry'), false);
  assert.ok(result.receipts.some(receipt => receipt.kind === 'model' && receipt.status === 'blocked'));
});

test('budget recovery retries with compacted schemas while keeping the authorized catalog', async () => {
  const registry = new ToolRegistry();
  for (const name of ['workspace_apply_edits', 'project_build', 'browser_act', 'terminal_exec', 'game_asset_generate', 'search_images', 'slot_design_math', 'web_scaffold_app', 'chat_asset_produce']) {
    registry.register({
      name, risk: 'read', description: 'Observe ' + name + ' ' + 'x'.repeat(200),
      execute: async () => ({ ok: true })
    });
  }
  let calls = 0;
  const seen = [];
  const model = {
    complete: async ({ tools }) => {
      calls++;
      seen.push(tools.map(tool => tool.name));
      if (calls === 1) {
        const error = new Error('COST_CEILING_EXCEEDED');
        error.code = 'COST_CEILING_EXCEEDED';
        error.safeContextRetry = true;
        error.reservationReason = 'DELEGATED_AGENT_BUDGET_EXCEEDED';
        error.budget = { remainingMicroUsd: 590_000 };
        throw error;
      }
      return { kind: 'final', text: 'Continued with the repair tools.' };
    }
  };
  const result = await runAgent({
    runId: 'budget-recovery-tools',
    goal: 'Reparera produktfelen och verifiera preview.',
    model, registry, authorizeTool: allow, answerPolicy,
    policy: runPolicy({ maxSteps: 2, maxModelRetries: 2 })
  });
  assert.equal(result.status, 'completed');
  assert.equal(calls, 2);
  assert.equal(seen[1].length, seen[0].length);
  assert.equal(seen[1].includes('project_build'), true);
  assert.equal(seen[1].includes('browser_act'), true);
  assert.equal(seen[1].includes('game_asset_generate'), true);
  assert.ok(result.receipts.some(receipt => receipt.kind === 'context' && receipt.name === 'budget_recovery'));
});

test('context budget fitting reuses project feedback for an unchanged decision', async () => {
 let feedbackCalls=0,modelCalls=0;
 const events=[];
 const model={
  budgetFit:async()=>({remainingMicroUsd:100,minimumMicroUsd:200}),
  complete:async()=>{modelCalls++;return {kind:'final',text:'Task inspection complete.'};}
 };
 const result=await runAgent({
  runId:'preparation-feedback-single-evidence',
  goal:'Compare the current project tools',
  model,registry:new ToolRegistry(),authorizeTool:allow,answerPolicy,
  projectFeedback:async()=>{feedbackCalls++;return {status:'observed',next:'inspect'};},
  onEvent:event=>events.push(event),
  policy:runPolicy({maxSteps:2,maxModelRetries:0})
 });
 assert.equal(result.status,'completed');
 assert.equal(modelCalls,1);
 assert.equal(feedbackCalls,1,'compact budget fitting must not re-read unchanged project feedback');
 assert.ok(events.some(event=>event.type==='agent.model_progress'&&event.phase==='context_ready'));
});

test('new evidence during context fitting invalidates cached project feedback', async () => {
 let feedbackCalls=0,modelCalls=0;
 const journal=new RunJournal({runId:'preparation-new-evidence',store:memoryJournalStore()});
 const model={
  budgetFit:async()=>{
   await journal.append({kind:'tool',name:'external_probe',status:'ok',
    input:{},output:{revision:'new'}});
   return {remainingMicroUsd:100,minimumMicroUsd:200};
  },
  complete:async()=>{modelCalls++;return {kind:'final',text:'Latest evidence received.'};}
 };
 const result=await runAgent({
  runId:'preparation-new-evidence',goal:'Compare current project evidence',
  model,registry:new ToolRegistry(),authorizeTool:allow,answerPolicy,journal,
  projectFeedback:async()=>{feedbackCalls++;return {status:'observed',next:'inspect'};},
  policy:runPolicy({maxSteps:2,maxModelRetries:0})
 });
 assert.equal(result.status,'completed');
 assert.equal(modelCalls,1);
 assert.equal(feedbackCalls,2,'a fresh tool receipt requires another feedback read');
});

test('a long-context request is fitted before the first paid model call', async () => {
  const registry = new ToolRegistry();
  for (const name of ['workspace_apply_edits', 'project_build', 'browser_act', 'terminal_exec', 'game_asset_generate', 'search_images', 'slot_design_math', 'web_scaffold_app', 'chat_asset_produce', 'browser_tabs']) {
    registry.register({
      name, risk: 'read', description: name + ' ' + 'y'.repeat(20_000),
      execute: async () => ({ ok: true })
    });
  }
  let presented = [];
  const result = await runAgent({
    runId: 'budget-preemptive-fit',
    goal: 'Reparera produktfelen och verifiera preview.',
    registry, authorizeTool: allow, answerPolicy,
    model: {
      complete: async ({ tools }) => {
        presented = tools.map(tool => tool.name);
        return { kind: 'final', text: 'The next step fits the remaining budget.' };
      }
    },
    policy: runPolicy({ maxSteps: 2, maxModelRetries: 1 })
  });
  assert.equal(result.status, 'completed');
  assert.equal(presented.includes('project_build'), true);
  assert.equal(presented.includes('game_asset_generate'), true);
  assert.equal(result.receipts.some(receipt => receipt.name === 'budget_recovery'), false);
});


test('host evidence completion saves a model call and preserves answer policy and finish guard',async()=>{
 for(const mode of ['accept','reject','guard','missing-receipt']){
  let calls=0;
  const registry=new ToolRegistry().register({name:'read_probe',description:'Read a stable probe',risk:'read',execute:async()=>({value:'observed'})});
  const result=await runAgent({
   runId:'evidence-completion-'+mode,goal:'Observe a probe',registry,authorizeTool:allow,
   answerPolicy:{validate:async text=>({ok:mode!=='reject'||text!=='Direct result'}),strip:async text=>text},
   finishGuard:()=>mode==='guard'?{reason:'MORE_EVIDENCE',message:'More evidence required'}:null,
   maxFinishGuardContinuations:0,
   evidenceCompletion:rows=>({answer:'Direct result',receiptId:mode==='missing-receipt'?'missing':rows.find(row=>row.kind==='tool'&&row.status==='ok')?.id}),
   model:{complete:async()=>++calls===1?{kind:'tool_calls',calls:[{id:'probe',name:'read_probe',arguments:{}}]}:{kind:'final',text:'Normal result'}},
   policy:runPolicy({maxSteps:4})
  });
  assert.equal(result.status,'completed');
  assert.equal(calls,mode==='accept'?1:2);
  assert.equal(result.answer,mode==='accept'?'Direct result':'Normal result');
  assert.equal(result.receipts.some(row=>row.name==='evidence_completion'),mode==='accept');
 }
});

 test('budget exhaustion event exposes bounded reservation diagnostics without granting spend',async()=>{
 const events=[];
 const error=Object.assign(new Error('COST_CEILING_EXCEEDED'),{code:'COST_CEILING_EXCEEDED',reservationReason:'MISSION_COST_CEILING_EXCEEDED',requestedMicroUsd:200000,budget:{remainingMicroUsd:100000,secret:'never expose'}});
 const result=await runAgent({runId:'budget-diagnostics',goal:'Continue construction',registry:new ToolRegistry(),authorizeTool:allow,answerPolicy,model:{complete:async()=>{throw error;}},policy:runPolicy({maxModelRetries:0}),onEvent:e=>events.push(e)});
 assert.equal(result.reason,'COST_CEILING_EXCEEDED');
 assert.deepEqual(events.find(e=>e.type==='agent.run_budget_exhausted').budgetDetails,{reservationReason:'MISSION_COST_CEILING_EXCEEDED',requestedMicroUsd:200000,remainingMicroUsd:100000});
 assert.deepEqual(result.budgetDetails,events.find(e=>e.type==='agent.run_budget_exhausted').budgetDetails);
 });

test('budget recovery permits a bounded transient provider retry after fitting', async () => {
  const registry = new ToolRegistry();
  for (const name of ['workspace_apply_edits', 'project_build', 'browser_act', 'terminal_exec', 'game_asset_generate', 'search_images', 'slot_design_math', 'web_scaffold_app', 'chat_asset_produce']) {
    registry.register({
      name, risk: 'read', description: 'Observe ' + name + ' ' + 'x'.repeat(200),
      execute: async () => ({ ok: true })
    });
  }
  let calls = 0;
  const seen = [];
  const model = {
    complete: async ({ tools }) => {
      calls++;
      seen.push(tools.map(tool => tool.name));
      if (calls === 1) {
        const error = new Error('COST_CEILING_EXCEEDED');
        error.code = 'COST_CEILING_EXCEEDED';
        error.safeContextRetry = true;
        error.reservationReason = 'DELEGATED_AGENT_BUDGET_EXCEEDED';
        error.budget = { remainingMicroUsd: 590_000 };
        throw error;
      }
      if (calls === 2) { const error = new Error('XAI_NETWORK_ERROR'); error.retryable = true; throw error; }
      return { kind: 'final', text: 'Continued with the repair tools.' };
    }
  };
  const result = await runAgent({
    runId: 'budget-recovery-tools',
    goal: 'Reparera produktfelen och verifiera preview.',
    model, registry, authorizeTool: allow, answerPolicy,
    policy: runPolicy({ maxSteps: 2, maxModelRetries: 2 })
  });
  assert.equal(result.status, 'completed');
  assert.equal(calls, 3);
  assert.equal(seen[1].length, seen[0].length);
  assert.equal(seen[1].includes('project_build'), true);
  assert.equal(seen[1].includes('browser_act'), true);
  assert.equal(seen[1].includes('game_asset_generate'), true);
  assert.ok(result.receipts.some(receipt => receipt.kind === 'context' && receipt.name === 'budget_recovery'));
});


test('explicitly enabled timeout recovery retains the goal and attempts a bounded next action',async()=>{
 let calls=0; const events=[];
 const result=await runAgent({runId:'timeout-recovery-increment',goal:'Construct an original model',registry:new ToolRegistry(),authorizeTool:allow,answerPolicy,model:{complete:async({messages})=>{calls++;if(calls===1)throw new Error('MODEL_TIMEOUT');assert.ok(messages.some(m=>String(m.content).includes('CONTINUATION RECOVERY')));return {kind:'final',text:'Next increment prepared.'};}},policy:runPolicy({maxModelTimeoutRetries:1,maxModelRetries:1,retryBaseDelayMs:0}),onEvent:e=>events.push(e)});
 assert.equal(calls,2);assert.equal(result.status,'completed');assert.ok(events.some(e=>e.type==='agent.model_retry'&&e.reason==='MODEL_TIMEOUT'));
});

import { isSuccessfulPlanToolReceipt } from '../src/core/agent-loop.mjs';
test('plan evidence rejects uncertain and partial tool outcomes',()=>{
 const receipt={kind:'tool',name:'read_probe',status:'ok'};
 for(const status of ['unknown','timed_out','partial','failed']) assert.equal(isSuccessfulPlanToolReceipt({...receipt,output:{status}}),false);
 assert.equal(isSuccessfulPlanToolReceipt({...receipt,name:'github_inspect_source',output:{sourceRead:false}}),false);
 assert.equal(isSuccessfulPlanToolReceipt({...receipt,output:{status:'ok'}}),true);
});

test('independent parallel reads overlap while a later write stays serial',async()=>{
 let inFlight=0,maxInFlight=0,writeStartedWhileReading=false,turn=0;
 const registry=new ToolRegistry()
  .register({name:'read_a',description:'Read A',risk:'read',concurrency:'parallel',execute:async()=>{
   inFlight++;maxInFlight=Math.max(maxInFlight,inFlight);await new Promise(resolve=>setTimeout(resolve,30));inFlight--;return {value:'a'};
  }})
  .register({name:'read_b',description:'Read B',risk:'read',concurrency:'parallel',execute:async()=>{
   inFlight++;maxInFlight=Math.max(maxInFlight,inFlight);await new Promise(resolve=>setTimeout(resolve,30));inFlight--;return {value:'b'};
  }})
  .register({name:'write_c',description:'Write C',risk:'write',concurrency:'serial',execute:async()=>{
   writeStartedWhileReading=inFlight>0;return {value:'c'};
  }});
 const result=await runAgent({
  runId:'parallel-source-reads',goal:'Read two files then write',registry,authorizeTool:allow,answerPolicy,
  model:{complete:async()=>++turn===1
   ? {kind:'tool_calls',calls:[
     {id:'read-a',name:'read_a',arguments:{}},
     {id:'read-b',name:'read_b',arguments:{}},
     {id:'write-c',name:'write_c',arguments:{}}
   ]}
   : {kind:'final',text:'The reads finished before the write.'}}
 });
 assert.equal(result.status,'completed');
 assert.equal(maxInFlight,2);
 assert.equal(writeStartedWhileReading,false);
});

test('an identical disproven strategy is blocked until the workspace revision changes',async()=>{
 let executions=0,calls=0;
 const registry=new ToolRegistry().register({
  name:'workspace_write_file',description:'Write one workspace file',risk:'write',
  capabilities:['workspace.write'],
  execute:async()=>{executions++;throw new Error('ASSERTION');}
 });
 const model={complete:async()=>{
  calls++;
  if(calls===1)return {kind:'tool_calls',calls:[{id:'write-1',name:'workspace_write_file',arguments:{path:'src/a.mjs',content:'broken'}}]};
  if(calls===2)return {kind:'tool_calls',calls:[{id:'write-2',name:'workspace_write_file',arguments:{path:'src/a.mjs',content:'broken'}}]};
  return {kind:'final',text:'The identical failed write was not repeated.'};
 }};
 const result=await runAgent({
  runId:'negative-strategy-block',goal:'Repair the file',model,registry,
  authorizeTool:allow,answerPolicy,toolCapabilities:['workspace.write'],workspaceRevision:3
 });
 assert.equal(result.status,'completed');
 assert.equal(executions,1);
 assert.equal(result.receipts.filter(receipt=>receipt.name==='workspace_write_file').at(-1).output.reason,'NEGATIVE_STRATEGY_DISPROVEN');
});

test('a timed-out identical call is not treated as a disproven strategy',async()=>{
 let executions=0,calls=0;
 const registry=new ToolRegistry().register({
  name:'workspace_read_file',description:'Read one workspace file',risk:'read',
  capabilities:['workspace.read'],
  execute:async()=>{executions++;throw new Error('TOOL_TIMEOUT_UNKNOWN');}
 });
 const model={complete:async()=>{
  calls++;
  if(calls<=2)return {kind:'tool_calls',calls:[{id:'read-'+calls,name:'workspace_read_file',arguments:{path:'src/a.mjs'}}]};
  return {kind:'final',text:'The read timed out twice; infrastructure failure is not a disproof.'};
 }};
 const result=await runAgent({
  runId:'negative-strategy-timeout',goal:'Read the file',model,registry,
  authorizeTool:allow,answerPolicy,toolCapabilities:['workspace.read'],workspaceRevision:3
 });
 assert.equal(result.status,'completed');
 assert.equal(executions,2);
 assert.equal(result.receipts.some(receipt=>receipt.output?.reason==='NEGATIVE_STRATEGY_DISPROVEN'),false);
});

test('a resumed checkpoint reattaches persisted tool images',async()=>{
 const checkpoints=new Map();
 const checkpointStore={
  async get({runId}){const row=checkpoints.get(runId);return row?structuredClone(row):null;},
  async save({runId,checkpoint}){const version=(checkpoints.get(runId)?.version??0)+1;checkpoints.set(runId,{version,checkpoint:structuredClone(checkpoint),integrity:'verified'});return {saved:true,version};},
  async clear({runId}){checkpoints.delete(runId);return {cleared:true};}
 };
 const image={type:'input_image',image_url:'data:image/png;base64,AAAA'};
 const registry=new ToolRegistry().register({
  name:'application_visual_observe',description:'Observe',risk:'write',execute:async()=>({status:'ok'}),
  toModelOutput:()=>[{type:'input_text',text:'View front'},image],
  restoreModelImages:async content=>content.map(part=>String(part.text??'').startsWith('[A bound construction render')?image:part)
 });
 const idempotency=memoryIdempotencyStore();
 const base={runId:'restore-images',goal:'Observe the scene',registry,authorizeTool:allow,answerPolicy,idempotency,checkpointStore};
 await runAgent({...base,policy:runPolicy({maxSteps:1}),model:{complete:async()=>({kind:'tool_calls',calls:[{id:'v1',name:'application_visual_observe',arguments:{}}]})}});
 let seen=null;
 await runAgent({...base,policy:runPolicy({maxSteps:3}),model:{complete:async({messages})=>{seen=messages;return {kind:'final',text:'Done.'};}}});
 assert.ok(seen?.some(message=>Array.isArray(message.content)&&message.content.some(part=>part.type==='input_image')));
});

test('denial after preflight compaction actually shrinks tool history without repeating writes', async () => {
  let writes = 0;
  const registry = new ToolRegistry().register({
    name: 'write_probe', description: 'Save once', risk: 'write',
    execute: async () => { writes++; return { summary: 'evidence'.repeat(800) }; }
  });
  const views = [];
  const result = await runAgent({
    runId: 'post-fit-denial', goal: 'Save test evidence once', registry, authorizeTool: allow, answerPolicy,
    policy: runPolicy({ maxSteps: 3, maxModelRetries: 1 }),
    model: {
      budgetFit: async ({messages}) => ({ remainingMicroUsd: 593800,
        minimumMicroUsd: messages.some(m => m.role === 'tool') ? 610000 : 10000 }),
      complete: async ({ messages }) => {
        const tool = messages.find(m => m.role === 'tool');
        if (!tool) return { kind: 'tool_calls', calls: [{ id: 'save-1', name: 'write_probe', arguments: {} }] };
        views.push(tool);
        if (views.length === 1) throw Object.assign(new Error('COST_CEILING_EXCEEDED'), {
          code: 'COST_CEILING_EXCEEDED', safeContextRetry: true, reservationReason: 'MISSION_COST_CEILING_EXCEEDED',
          budget: { remainingMicroUsd: 593800 }, requestedMicroUsd: 651800
        });
        return { kind: 'final', text: 'Saved once.' };
      }
    }
  });
  assert.equal(result.status, 'completed');
  assert.equal(writes, 1);
  assert.equal(views.length, 2);
  assert.equal(views[1].toolCallId, views[0].toolCallId);
  assert.ok(views[1].content.length < views[0].content.length);
  assert.equal(result.receipts.find(row => row.name === 'write_probe').output.summary.length, 6400);
});

test('a compact schema alone never authorizes another identical reservation attempt', async () => {
  let calls = 0;
  const registry = new ToolRegistry();
  for (let i = 0; i < 20; i++) registry.register({ name: 'probe_' + i, risk: 'read', description: 'Probe', execute: async () => ({}) });
  const result = await runAgent({
    runId: 'identical-budget-fit', goal: 'Inspect the current tools', registry, authorizeTool: allow, answerPolicy,
    policy: runPolicy({ maxSteps: 2, maxModelRetries: 2 }),
    model: {
      inputUpperBound: () => 81000,
      complete: async () => {
        calls++;
        throw Object.assign(new Error('COST_CEILING_EXCEEDED'), {
          code: 'COST_CEILING_EXCEEDED', safeContextRetry: true, reservationReason: 'MISSION_COST_CEILING_EXCEEDED',
          budget: { remainingMicroUsd: 593800 }, requestedMicroUsd: 651800
        });
      }
    }
  });
  assert.equal(calls, 1);
  assert.equal(result.reason, 'COST_CEILING_EXCEEDED');
  assert.equal(result.budgetDetails.requestedMicroUsd, 651800);
});
