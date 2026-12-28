import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveChatMissionRecovery} from '../src/core/chat-mission-recovery.mjs';
const event=(type,runId,payload={})=>({type,payload:{...payload,...(runId?{runId}:{})}});
test('fresh mission starts a new run when no run is in flight',()=>{
 assert.deepEqual(resolveChatMissionRecovery([
  event('mission.accepted',null,{goal:'Build a site'}),
  event('mission.agent_run_started','run-1'),
  event('mission.agent_run_completed','run-1',{status:'completed'}),
  event('mission.assistant_response','run-1',{message:'The site is ready.'})
 ],'Add a contact page'),{status:'fresh',runId:null});
});
test('same interrupted user message resumes with the original run ID',()=>{
 assert.deepEqual(resolveChatMissionRecovery([
  event('mission.accepted',null,{goal:'Build a site'}),
  event('mission.agent_run_started','run-stable')
 ],'Build a site'),{status:'resume',runId:'run-stable'});
});
test('a different user message cannot bypass an unresolved run',()=>{
 assert.deepEqual(resolveChatMissionRecovery([
  event('mission.accepted',null,{goal:'Build a site'}),
  event('mission.agent_run_started','run-stable')
 ],'Now deploy it'),{status:'blocked',reason:'MISSION_RECOVERY_REQUIRED'});
});
test('multiple unresolved runs fail closed instead of guessing which execution to resume',()=>{
 assert.deepEqual(resolveChatMissionRecovery([
  event('mission.accepted',null,{goal:'Build a site'}),
  event('mission.message_received',null,{message:'Build a site'}),
  event('mission.agent_run_started','run-1'),
  event('mission.agent_run_started','run-2')
 ],'Build a site'),{status:'blocked',reason:'MISSION_MULTIPLE_INTERRUPTED_RUNS'});
});
test('a cancelled attempt resumes under the same run ID to reconcile ambiguous tool outcomes',()=>{
 assert.deepEqual(resolveChatMissionRecovery([
  event('mission.accepted',null,{goal:'Build a site'}),
  event('mission.agent_run_started','run-stable'),
  event('mission.agent_run_completed','run-stable',{status:'cancelled',attemptId:'attempt-1'})
 ],'Build a site'),{status:'resume',runId:'run-stable'});
});
test('a failed attempt resumes under the same run ID so completed tool calls are reused',()=>{
 assert.deepEqual(resolveChatMissionRecovery([
  event('mission.accepted',null,{goal:'Build a site'}),
  event('mission.agent_run_started','run-stable'),
  event('mission.agent_run_completed','run-stable',{status:'failed',attemptId:'attempt-1'})
 ],'Build a site'),{status:'resume',runId:'run-stable'});
});
test('a failed attempt with a persisted owner-facing answer still resumes the same run',()=>{
 assert.deepEqual(resolveChatMissionRecovery([
  event('mission.accepted',null,{goal:'Build a site'}),
  event('mission.agent_run_started','run-stable'),
  event('mission.agent_run_completed','run-stable',{status:'failed',attemptId:'attempt-1'}),
  event('mission.assistant_response','run-stable',{message:'Agentkörningen stoppades säkert (XAI_REQUEST_REJECTED).',status:'failed'})
 ],'Build a site'),{status:'resume',runId:'run-stable'});
});
test('a cancelled attempt with a persisted owner-facing answer still resumes the same run',()=>{
 assert.deepEqual(resolveChatMissionRecovery([
  event('mission.accepted',null,{goal:'Build a site'}),
  event('mission.agent_run_started','run-stable'),
  event('mission.agent_run_completed','run-stable',{status:'cancelled',attemptId:'attempt-1'}),
  event('mission.assistant_response','run-stable',{message:'Agentkörningen stoppades säkert (OWNER_CANCELLED).',status:'cancelled'})
 ],'Build a site'),{status:'resume',runId:'run-stable'});
});
test('a successful run does not resume for the same message',()=>{
 assert.deepEqual(resolveChatMissionRecovery([
  event('mission.accepted',null,{goal:'Build a site'}),
  event('mission.agent_run_started','run-stable'),
  event('mission.agent_run_completed','run-stable',{status:'completed'}),
  event('mission.assistant_response','run-stable',{message:'The site is ready.'})
 ],'Build a site'),{status:'fresh',runId:null});
});
test('a newer attempt for the same run replaces its prior retryable state',()=>{
 assert.deepEqual(resolveChatMissionRecovery([
  event('mission.accepted',null,{goal:'Build a site'}),
  event('mission.agent_run_started','run-stable'),
  event('mission.agent_run_completed','run-stable',{status:'cancelled'}),
  event('mission.agent_run_started','run-stable',{attemptId:'attempt-2'})
 ],'Build a site'),{status:'resume',runId:'run-stable'});
});

test('an older interrupted run does not poison recovery after a later user turn',()=>{
 const rows=[
  {seq:1,type:'mission.accepted',payload:{goal:'First task'}},
  {seq:2,type:'mission.agent_run_started',payload:{runId:'old-run'}},
  {seq:3,type:'mission.agent_run_completed',payload:{runId:'old-run',status:'failed'}},
  {seq:4,type:'mission.message_received',payload:{message:'Second task'}},
  {seq:5,type:'mission.agent_run_started',payload:{runId:'new-run'}},
  {seq:6,type:'mission.agent_run_completed',payload:{runId:'new-run',status:'completed'}},
  {seq:7,type:'mission.assistant_response',payload:{runId:'new-run',message:'Second task done'}}
 ];
 assert.deepEqual(resolveChatMissionRecovery(rows,'Second task'),{status:'fresh',runId:null});
});
test('only the latest interrupted user turn is resumed',()=>{
 const rows=[
  {seq:1,type:'mission.accepted',payload:{goal:'First task'}},
  {seq:2,type:'mission.agent_run_completed',payload:{runId:'old-run',status:'failed'}},
  {seq:3,type:'mission.message_received',payload:{message:'Second task'}},
  {seq:4,type:'mission.agent_run_started',payload:{runId:'current-run'}}
 ];
 assert.deepEqual(resolveChatMissionRecovery(rows,'Second task'),{status:'resume',runId:'current-run'});
});

test('a completed run without a persisted assistant response resumes to finish the same turn',()=>{
 assert.deepEqual(resolveChatMissionRecovery([
  {seq:1,type:'mission.accepted',payload:{goal:'Build a site'}},
  {seq:2,type:'mission.agent_run_started',payload:{runId:'run-stable'}},
  {seq:3,type:'mission.agent_run_completed',payload:{runId:'run-stable',status:'completed'}}
 ],'Build a site'),{status:'resume',runId:'run-stable'});
});


test('an owner decision answer is a control signal, not a new mission goal',()=>{
 const rows=[
  {seq:1,type:'mission.accepted',payload:{goal:'Publicera utkastet'}},
  {seq:2,type:'mission.agent_run_started',payload:{runId:'run-choice'}},
  {seq:3,type:'mission.agent_run_completed',payload:{runId:'run-choice',status:'awaiting_input'}},
  {seq:4,type:'mission.assistant_response',payload:{runId:'run-choice',status:'awaiting_input',message:'Välj miljö'}},
  {seq:5,type:'mission.message_received',actor:{kind:'owner',id:'studio-owner-decision'},payload:{message:'Staging',decisionId:'d_'+'d'.repeat(32),optionId:'staging'}}
 ];
 assert.deepEqual(resolveChatMissionRecovery(rows,'Publicera utkastet'),{status:'fresh',runId:null});
 assert.deepEqual(resolveChatMissionRecovery(rows,'Staging'),{status:'fresh',runId:null});
});

test('a browser handoff reply is a control signal, not a new mission goal',()=>{
 const rows=[
  {seq:1,type:'mission.accepted',payload:{goal:'Build a site'}},
  {seq:2,type:'mission.agent_run_started',payload:{runId:'run-stable'}},
  {seq:3,type:'mission.message_received',actor:{kind:'owner',id:'studio-handoff'},payload:{message:'Klar',handoffId:'handoff_'+'a'.repeat(32)}}
 ];
 assert.deepEqual(resolveChatMissionRecovery(rows,'Build a site'),{status:'resume',runId:'run-stable'});
 assert.deepEqual(resolveChatMissionRecovery(rows,'Klar'),{status:'blocked',reason:'MISSION_RECOVERY_REQUIRED'});
});

test('unknown run outcomes fail closed instead of starting a fresh execution',()=>{
 for (const status of ['unknown','not_run','timed_out','abandoned','future-status']) {
  assert.deepEqual(resolveChatMissionRecovery([
   event('mission.accepted',null,{goal:'Transfer funds'}),
   event('mission.agent_run_started','run-ambiguous'),
   event('mission.agent_run_completed','run-ambiguous',{status})
  ],'Transfer funds'),{status:'blocked',reason:'MISSION_RUN_OUTCOME_UNKNOWN'},status+' must not be treated as a fresh turn');
 }
});

test('a completed run without a response remains resumable, not unknown',()=>{
 assert.deepEqual(resolveChatMissionRecovery([
  event('mission.accepted',null,{goal:'Build a site'}),
  event('mission.agent_run_started','run-stable'),
  event('mission.agent_run_completed','run-stable',{status:'completed'})
 ],'Build a site'),{status:'resume',runId:'run-stable'});
});

test('persisted terminal chat outcomes do not poison the next user turn',()=>{
 for (const status of ['completed','completed_with_caveat','blocked','awaiting_approval','awaiting_input']) {
  assert.deepEqual(resolveChatMissionRecovery([
   event('mission.accepted',null,{goal:'Original task'}),
   event('mission.agent_run_started','run-terminal'),
   event('mission.agent_run_completed','run-terminal',{status}),
   event('mission.assistant_response','run-terminal',{message:'Recorded response',status})
  ],'Next task'),{status:'fresh',runId:null},status+' with a persisted response is terminal');
 }
});

test('terminal outcomes without a persisted response resume the same run to finish persistence',()=>{
 for (const status of ['completed','completed_with_caveat','blocked','awaiting_approval']) {
  assert.deepEqual(resolveChatMissionRecovery([
   event('mission.accepted',null,{goal:'Original task'}),
   event('mission.agent_run_started','run-terminal'),
   event('mission.agent_run_completed','run-terminal',{status})
  ],'Original task'),{status:'resume',runId:'run-terminal'},status+' without a response must not be discarded');
 }
});

test('an explicit continuation resumes unfinished caveat work under the original run',()=>{
 const rows=[
  event('mission.accepted',null,{goal:'Compare the releases'}),
  event('mission.agent_run_started','run-open'),
  event('mission.agent_run_completed','run-open',{status:'completed_with_caveat'}),
  event('mission.assistant_response','run-open',{message:'Partial result',status:'completed_with_caveat'})
 ];
 assert.deepEqual(resolveChatMissionRecovery(rows,'fortsätt',{continuation:true}),{status:'resume',runId:'run-open',continuation:true});
 assert.deepEqual(resolveChatMissionRecovery(rows,'Add a contact page'),{status:'fresh',runId:null});
 assert.deepEqual(resolveChatMissionRecovery(rows,'fortsätt'),{status:'fresh',runId:null});
});

test('a successful completed run stays fresh even when the owner says continue',()=>{
 assert.deepEqual(resolveChatMissionRecovery([
  event('mission.accepted',null,{goal:'Build a site'}),
  event('mission.agent_run_started','run-stable'),
  event('mission.agent_run_completed','run-stable',{status:'completed'}),
  event('mission.assistant_response','run-stable',{message:'The site is ready.'})
 ],'fortsätt',{continuation:true}),{status:'fresh',runId:null});
});

test('a continuation message can resume an unresolved run without changing its identity',()=>{
 assert.deepEqual(resolveChatMissionRecovery([
  event('mission.accepted',null,{goal:'Build a site'}),
  event('mission.agent_run_started','run-stable')
 ],'fortsätt',{continuation:true}),{status:'resume',runId:'run-stable',continuation:true});
});

test('a latest user turn without sequence metadata never inherits an older turn boundary',()=>{
 const rows=[
  {seq:1,type:'mission.accepted',payload:{goal:'First task'}},
  {seq:2,type:'mission.agent_run_started',payload:{runId:'old-run'}},
  {type:'mission.message_received',payload:{message:'Second task'}},
  {seq:4,type:'mission.agent_run_started',payload:{runId:'current-run'}}
 ];
 assert.deepEqual(resolveChatMissionRecovery(rows,'Second task'),{status:'resume',runId:'current-run'});
});

test('explicit continuation preserves a blocked run with a persisted response',()=>{
 const rows=[event('mission.accepted',null,{goal:'Build a model'}),event('mission.agent_run_started','run-stable'),event('mission.agent_run_completed','run-stable',{status:'blocked'}),event('mission.assistant_response','run-stable',{message:'Budget paused'})];
 assert.deepEqual(resolveChatMissionRecovery(rows,'fortsätt',{continuation:true}),{status:'resume',runId:'run-stable',continuation:true});
 assert.deepEqual(resolveChatMissionRecovery(rows,'New task'),{status:'fresh',runId:null});
});
test('a persisted cost-ceiling pause remains continuable on the original run',()=>{
 const rows=[
  event('mission.accepted',null,{goal:'Build a model'}),
  event('mission.agent_run_started','run-stable'),
  event('mission.agent_run_completed','run-stable',{status:'blocked',reason:'COST_CEILING_EXCEEDED'}),
  event('mission.assistant_response','run-stable',{message:'Budget paused',status:'blocked',reason:'COST_CEILING_EXCEEDED'})
 ];
 assert.deepEqual(resolveChatMissionRecovery(rows,'Build a model'),{status:'resume',runId:'run-stable'});
 assert.deepEqual(resolveChatMissionRecovery(rows,'fortsätt',{continuation:true}),{status:'resume',runId:'run-stable',continuation:true});
 assert.equal(resolveChatMissionRecovery(rows,'New task').status,'fresh');
 assert.equal(resolveChatMissionRecovery(rows,'New task').runId,null);
});
test('a persisted zero-credit pause remains continuable on the original run',()=>{
 const rows=[
  event('mission.accepted',null,{goal:'Build a model'}),
  event('mission.agent_run_started','run-stable'),
  event('mission.agent_run_completed','run-stable',{status:'blocked',reason:'ZERO_CREDITS'}),
  event('mission.assistant_response','run-stable',{message:'Credits paused',status:'blocked',reason:'ZERO_CREDITS'})
 ];
 assert.deepEqual(resolveChatMissionRecovery(rows,'Build a model'),{status:'resume',runId:'run-stable'});
});
test('a persisted runtime-budget or timeout pause remains continuable on the original run',()=>{
 for (const reason of ['RUN_TIME_BUDGET','MODEL_TIMEOUT','STEP_BUDGET','TOOL_CALL_BUDGET']) {
  const rows=[
   event('mission.accepted',null,{goal:'Build a model'}),
   event('mission.agent_run_started','run-stable'),
   event('mission.agent_run_completed','run-stable',{status:'blocked',reason}),
   event('mission.assistant_response','run-stable',{message:'Paused',status:'blocked',reason})
  ];
  assert.deepEqual(resolveChatMissionRecovery(rows,'Build a model'),{status:'resume',runId:'run-stable'},reason);
 }
});
test('a persisted GitHub blocked delivery stays terminal unless the owner continues',()=>{
 const rows=[
  event('mission.accepted',null,{goal:'Inspect the repository'}),
  event('mission.agent_run_started','run-stable'),
  event('mission.agent_run_completed','run-stable',{status:'blocked',reason:'GITHUB_CONNECTION_REQUIRED'}),
  event('mission.assistant_response','run-stable',{message:'Connect GitHub',status:'blocked',reason:'GITHUB_CONNECTION_REQUIRED'})
 ];
 assert.deepEqual(resolveChatMissionRecovery(rows,'Inspect the repository'),{status:'fresh',runId:null});
 assert.deepEqual(resolveChatMissionRecovery(rows,'fortsätt',{continuation:true}),{status:'resume',runId:'run-stable',continuation:true});
});
test('repeated explicit continuation retains its continuation marker',()=>{
 const rows=[event('mission.accepted',null,{goal:'Build a model'}),event('mission.message_received',null,{message:'fortsätt'}),event('mission.agent_run_started','run-stable')];
 assert.deepEqual(resolveChatMissionRecovery(rows,'fortsätt',{continuation:true}),{status:'resume',runId:'run-stable',continuation:true});
});
