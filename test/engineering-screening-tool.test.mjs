import test from 'node:test';
import assert from 'node:assert/strict';
import {runAerodynamicScreening,createEngineeringScreeningTool} from '../src/core/engineering-screening-tool.mjs';
const input={density:1.2,area:2,speeds:[10,20],baseline:{id:'base',cd:1,downforceCoefficient:2},candidates:[{id:'better',cd:0.8,downforceCoefficient:2},{id:'tradeoff',cd:0.5,downforceCoefficient:1}]};
test('matched SI conditions and nondominated designs',()=>{
 const r=runAerodynamicScreening(input);
 assert.equal(r.results[0].samples[0].dragN,120);
 assert.equal(r.results[0].samples[1].dragN,480);
 assert.equal(r.results[0].samples[1].dragPowerW,9600);
 assert.deepEqual(r.frontier,['better','tradeoff']);
 assert.equal(r.physicalValidation,'not_run');
 assert.equal(r.evidenceSha256,runAerodynamicScreening({...input,speeds:[20,10]}).evidenceSha256);
});
test('reject invalid and duplicate designs',()=>{
 assert.throws(()=>runAerodynamicScreening({...input,density:NaN}));
 assert.throws(()=>runAerodynamicScreening({...input,candidates:[input.baseline]}));
});
test('registered tool emits analytical evidence only',async()=>{
 const events=[];
 const r=await createEngineeringScreeningTool({emit:e=>events.push(e)}).execute(input);
 assert.equal(events[0].evidenceSha256,r.evidenceSha256);
 assert.equal(events[0].admission,'analytical_screening_only');
});
