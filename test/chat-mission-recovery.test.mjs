import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveChatMissionRecovery} from '../src/core/chat-mission-recovery.mjs';
const event=(type,runId,payload={})=>({type,payload:{...payload,...(runId?{runId}:{})}});
test('fresh mission starts a new run when no run is in flight',()=>{
 assert.deepEqual(resolveChatMissionRecovery([
  event('mission.accepted',null,{goal:'Build a site'}),
  event('mission.agent_run_started','run-1'),
  event('mission.agent_run_completed','run-1',{status:'completed'})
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
  event('mission.agent_run_started','run-1'),
  event('mission.message_received',null,{message:'Build a site'}),
  event('mission.agent_run_started','run-2')
 ],'Build a site'),{status:'blocked',reason:'MISSION_MULTIPLE_INTERRUPTED_RUNS'});
});
test('a completed retry does not resume a stale run',()=>{
 assert.deepEqual(resolveChatMissionRecovery([
  event('mission.accepted',null,{goal:'Build a site'}),
  event('mission.agent_run_started','run-1'),
  event('mission.agent_run_completed','run-1',{status:'failed'})
 ],'Build a site'),{status:'fresh',runId:null});
});
