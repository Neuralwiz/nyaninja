import test from 'node:test';
import assert from 'node:assert/strict';
import {evolveBeam,createGenesisExperimentTool} from '../src/core/genesis-experiment-runtime.mjs';
const input={conditions:{lengthM:1,loadN:100,youngPa:70e9,densityKgM3:2700,maxStressPa:100e6,maxDeflectionM:.01},baseline:{id:'base',widthM:.04,heightM:.08},axes:[{metric:'massKg',unit:'kg',min:0,max:10,bins:4},{metric:'deflectionM',unit:'m',min:0,max:.01,bins:4}],generations:4,evaluationBudget:12};
test('Genesis improves feasible baseline within unique design budget and reproduces result',()=>{
 const r=evolveBeam(input);
 assert.ok(r.best.massKg<r.initial.massKg);
 assert.equal(r.best.feasible,true);
 assert.ok(r.evaluations<=12);
 assert.equal(r.replayMatches,true);
 assert.equal(r.independentVerification,'not_run');
 assert.equal(r.evolutionSha256,evolveBeam(input).evolutionSha256);
 assert.throws(()=>evolveBeam({...input,evaluationBudget:65}));
});
test('Operator capability emits bound evidence without claiming independent validation',async()=>{
 const events=[];
 const tool=createGenesisExperimentTool({emit:e=>events.push(e),projectId:'project'});
 const r=await tool.execute(input);
 assert.equal(r.status,'passed');
 assert.equal(events[0].evolutionSha256,r.evolutionSha256);
 assert.equal(r.worldState.projectId,'project');
 assert.equal(events[0].worldSha256,r.worldState.worldSha256);
 assert.ok(r.solverEvaluations>r.evaluations);
 assert.equal(events[0].independentVerification,'not_run');
});
