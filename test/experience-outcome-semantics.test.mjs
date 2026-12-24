import test from 'node:test';
import assert from 'node:assert/strict';
import { consolidateMissionExperience } from '../src/reality/experience-consolidation.mjs';

test('successful transport does not erase explicit tool failure or unfinished construction', async () => {
  const outputs = [{status:'not_run'}, {status:'failed'}, {status:'candidate_stored',continueMission:true}, {status:'passed'}, {}];
  const entries = outputs.map((output,i)=>({id:String(i),hash:String(i+1).repeat(64),kind:'tool',name:'construct',status:'ok',input:{},output}));
  const journal = {entries,verify:async()=>true,append:async row=>{const receipt={...row,id:'summary',hash:'a'.repeat(64)};entries.push(receipt);return receipt;}};
  const result = await consolidateMissionExperience({journal});
  assert.deepEqual(result.summary.counts,{success:2,failure:1,unknown:2,partial:0,blocked:0,other:0});
  assert.equal((await consolidateMissionExperience({journal})).status,'already_consolidated');
});
