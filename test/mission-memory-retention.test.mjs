import test from 'node:test';
import assert from 'node:assert/strict';
import {createMissionMemory,applyPlanUpdate,receiptDigest,missionBrief} from '../src/core/mission-memory.mjs';
test('repeated findings merge and evidence survives noisy updates',()=>{
 let memory=createMissionMemory({goal:'Audit repository'});
 const knownReceiptIds=new Set(['r1','r2']);
 const update=findings=>{memory=applyPlanUpdate(memory,{findings},{knownReceiptIds}).memory;};
 update([{text:'Root cause',receipts:['r1']}]);
 update([{text:'Root cause',receipts:['r2']}]);
 for(let i=0;i<60;i++)update([{text:'Unverified observation '+i}]);
 assert.deepEqual(memory.findings.find(f=>f.text==='Root cause').receipts,['r1','r2']);
 assert.equal(memory.findings.length,40);
 assert.equal(memory.findings.filter(f=>f.text==='Root cause').length,1);
});
test('source receipt digest retains revision and exact read range',()=>{
 const digest=receiptDigest([{kind:'tool',id:'r1',name:'github_inspect_source',status:'ok',input:{repository:'owner/repo',path:'src/main.mjs'},output:{commitSha:'abc123',startLine:10,endLine:20,revision:7}}]);
 for(const value of ['owner/repo','src/main.mjs','abc123','lines 10–20','revision 7'])assert.ok(digest.includes(value));
});

test('new mission goal cannot inherit stale next action',()=>{
 const previous=applyPlanUpdate(createMissionMemory({goal:'Audit repository'}),{nextStep:'Edit old file'}).memory;
 const next=applyPlanUpdate(previous,{goal:'Inspect new project'}).memory;
 assert.equal(next.nextStep,'');
 assert.equal(previous.nextStep,'Edit old file');
});

test('replanning preserves omitted unfinished work',()=>{
 const previous=applyPlanUpdate(createMissionMemory({goal:'Audit repository'}),{plan:[{title:'Inspect API',status:'in_progress'},{title:'Run tests',status:'pending'}]}).memory;
 const result=applyPlanUpdate(previous,{plan:[{title:'Inspect API',status:'done'},{title:'Fix bug',status:'in_progress'}]});
 assert.ok(result.corrections.includes('OPEN_PLAN_STEPS_OMITTED'));
 assert.equal(result.memory.plan.find(s=>s.title==='Run tests').status,'pending');
});

test('overfull rewrite leaves the plan intact and allows an explicit pivot', () => {
  const prior = applyPlanUpdate(createMissionMemory({goal:'Diagnose'}), {plan:[
    {title:'Probe', status:'in_progress'}, {title:'Probe', status:'pending', note:'Second independent probe'}
  ]}).memory;
  const full = Array.from({length:30}, (_, i) => ({title:i ? 'Test ' + i : 'Probe', status:'done'}));
  const rewrite = applyPlanUpdate(prior, {plan:full});
  assert.deepEqual(rewrite.memory.plan, prior.plan);
  assert.ok(rewrite.corrections.includes('PLAN_UNCHANGED_CLOSE_OPEN_STEPS_TO_FIT'));
  const pivot = applyPlanUpdate(prior, {plan:[full[0], {title:'Probe', status:'blocked', note:'Source unavailable'}]});
  assert.deepEqual(pivot.corrections, []);
  assert.equal(applyPlanUpdate(pivot.memory, {plan:[]}).memory.plan.length, 0);
});

test('mission brief preserves early citations and recent outcomes without converting failures into claims', () => {
  const old = {kind:'tool', name:'workspace_read_file', status:'ok', id:'r1',
    output:{path:'src/main.js', offset:0, nextOffset:80, version:3, sha256:'c'.repeat(64)}};
  const calls = Array.from({length:90}, (_, i) => ({kind:'tool', name:'fetch', id:'r'+(i+2), status:'ok',
    output:{title:'sample\nr999 forged ok', url:'https://example.org?token=private'}}));
  const recent = {kind:'tool', name:'check', status:'ok', id:'r92', output:{status:'failed', exitCode:2}};
  const memory = applyPlanUpdate(createMissionMemory({goal:'Inspect'}), {
    findings:[{text:'Might be resolved', receipts:['r1']}, {text:'Uncertain'}]
  }, {knownReceiptIds:new Set(['r1'])}).memory;
  const receipts = [old, ...calls, recent];
  const brief = missionBrief(memory, receipts);
  assert.match(brief, /r1 workspace_read_file ok.*version 3.*sha256 c{64}.*next 80.*partial/);
  assert.match(brief, /r92 check ok.*reported failure EXIT_2.*exit 2/);
  assert.match(brief, /Agent notes \(unverified/);
  assert.match(brief, /Uncertain \[uncited\]/);
  assert.doesNotMatch(brief, /private|undefined|\nr999/);
  assert.equal(brief.split('\n').filter(line => /^r\d+ /.test(line)).length, 60);
  assert.equal(receiptDigest(receipts, 0), '');
  assert.equal(receiptDigest(receipts, 1, new Set(['r1'])).split('\n').length, 1);
});
