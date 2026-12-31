import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../demo/studio/studio.js', import.meta.url), 'utf8');
const follow = source.slice(source.indexOf('let sharedFollowBusy='), source.indexOf('window.addEventListener("nyaninja:workspace"', source.indexOf('let sharedFollowBusy=')));
function device() {
  const active = { projectId: 'a'.repeat(32), missionId: 'm1' };
  const payload = { ok: true, mission: { ...active }, messages: [{ id:'1', content:'ABC', status:'working' }], budget:{ remainingMicroUsd:2000000 } };
  const updates = [], restores = [];
  const ctx = { activeMissionId:'m1', projectId:active.projectId, projectAccessKey:'test', pendingHandoff:false,
    window:{ nyaNinjaWorkspaceSnapshot:()=>({account:true,active}) },
    $:()=>({classList:{contains:()=>false}, value:''}),
    fetch:async()=>({ok:true,json:async()=>payload}),
    applyMissionBudget:b=>updates.push(b.remainingMicroUsd),
    restoreChatSession:async()=>{restores.push(ctx.activeMissionId);return true;}
  };
  vm.runInNewContext(follow,ctx);
  return { ctx, active, payload, updates, restores, poll:()=>ctx.followSharedWorkspace() };
}

test('same-length change and terminal status propagate across devices', async()=>{
  const {poll,payload,restores}=device();
  await poll();
  payload.messages[0].content='XYZ';
  await poll();
  payload.messages[0].status='blocked';
  await poll();
  await poll();
  assert.equal(restores.length,3);
});

test('budget settlement without a new message updates the panel without replacing chat', async()=>{
  const {poll,payload,updates,restores}=device();
  await poll();
  payload.budget.remainingMicroUsd=1200000;
  await poll();
  assert.equal(updates.at(-1),1200000);
  assert.equal(restores.length,1);
});

test('never apply a different mission or project response to the open chat',async()=>{
  for(const field of ['projectId','missionId']){
    const {poll,payload,updates,restores}=device();
    payload.mission[field]='different';
    await poll();
    assert.deepEqual(updates,[]);
    assert.deepEqual(restores,[]);
  }
});

test('a different device selection cannot navigate or overwrite an explicit open chat', async()=>{
  const {poll,active,restores}=device();
  active.missionId='other';
  await poll();
  assert.deepEqual(restores,[]);
});
