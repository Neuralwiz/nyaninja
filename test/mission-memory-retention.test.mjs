import test from 'node:test';
import assert from 'node:assert/strict';
import {createMissionMemory,applyPlanUpdate,receiptDigest,planText} from '../src/core/mission-memory.mjs';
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

test('compacted findings distinguish receipt references from verified support',()=>{
 const memory=applyPlanUpdate(createMissionMemory({goal:'Audit'}),{findings:[{text:'Observed issue',receipts:['r1']},{text:'Possible cause'}]},{knownReceiptIds:new Set(['r1'])}).memory;
 const rendered=planText(memory);
 assert.match(rendered,/working notes, not verified facts/);
 assert.match(rendered,/support not established: r1/);
 assert.match(rendered,/unverified: no known receipt/);
});

test('compacted receipt digest preserves semantic uncertainty despite transport success',()=>{
 const receipt={kind:'tool',id:'r1',name:'github_inspect_source',status:'ok',output:{sourceRead:false}};
 assert.match(receiptDigest([receipt]),/semantic outcome unknown/);
 assert.match(receiptDigest([{...receipt,output:{status:'failed'}}]),/semantic outcome failed/);
 assert.doesNotMatch(receiptDigest([{...receipt,output:{sourceRead:true}}]),/semantic outcome/);
});

import { retireOldToolImages, RETIRED_IMAGE_TEXT } from '../src/core/mission-memory.mjs';
test('retired screenshot markers collapse without losing live or owner images',()=>{
 const image={type:'input_image',image_url:'data:image/png;base64,AA=='};
 const owner={role:'user',content:[image]};
 const messages=[owner,{role:'tool',content:[image,image,image,{type:'input_text',text:'evidence'},image]}];
 assert.equal(retireOldToolImages(messages,1),3);
 assert.equal(messages[0],owner);
 assert.deepEqual(messages[1].content,[{type:'input_text',text:RETIRED_IMAGE_TEXT},{type:'input_text',text:'evidence'},image]);
 assert.equal(retireOldToolImages(messages,1),0);
});
