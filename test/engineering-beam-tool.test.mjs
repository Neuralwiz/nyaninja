import test from 'node:test';
import assert from 'node:assert/strict';
import {runBeamScreening,createBeamScreeningTool} from '../src/core/engineering-beam-tool.mjs';
const input={lengthM:1,loadN:100,youngPa:70e9,densityKgM3:2700,maxStressPa:100e6,maxDeflectionM:.01,candidates:[{id:'a',widthM:.02,heightM:.04},{id:'b',widthM:.02,heightM:.08}]};
test('doubling height doubles mass and reduces stress and deflection',()=>{
 const r=runBeamScreening(input),[a,b]=r.results;
 assert.equal(b.massKg/a.massKg,2);
 assert.equal(a.stressPa/b.stressPa,4);
 assert.equal(a.deflectionM/b.deflectionM,8);
 assert.deepEqual(r.frontier,['a','b']);
 assert.equal(r.physicalValidation,'not_run');
 assert.equal(r.evidenceSha256,runBeamScreening(input).evidenceSha256);
});
test('reject invalid geometry and filter infeasible candidates',()=>{
 assert.throws(()=>runBeamScreening({...input,candidates:[{id:'bad',widthM:0,heightM:.04}]}));
 assert.deepEqual(runBeamScreening({...input,maxDeflectionM:1e-6}).frontier,[]);
});
test('emit evidence with limited admission',async()=>{
 const events=[];
 const r=await createBeamScreeningTool({emit:e=>events.push(e)}).execute(input);
 assert.equal(events[0].evidenceSha256,r.evidenceSha256);
 assert.equal(events[0].admission,'analytical_screening_only');
});
