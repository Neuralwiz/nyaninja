import test from 'node:test';
import assert from 'node:assert/strict';
import {evolveBeam,projectGenesisWorld} from '../src/core/genesis-experiment-runtime.mjs';
import {compareWorldStates} from '../src/core/genesis-world-state.mjs';
test('Genesis world invalidates dependent evidence after contract revision',()=>{
 const report=evolveBeam({conditions:{lengthM:1,loadN:100,youngPa:70e9,densityKgM3:2700,maxStressPa:100e6,maxDeflectionM:.01},baseline:{id:'base',widthM:.04,heightM:.08},axes:[{metric:'massKg',unit:'kg',min:0,max:10,bins:4},{metric:'deflectionM',unit:'m',min:0,max:.01,bins:4}],generations:2,evaluationBudget:8});
 const world=projectGenesisWorld('project',report);
 assert.ok(world.nodes.every(n=>n.status==='current'));
 const next={projectId:world.projectId,nodes:world.nodes.map(n=>n.id==='contract'?{...n,sha256:'f'.repeat(64)}:n)};
 const delta=compareWorldStates(world,next);
 assert.ok(delta.requiresRevalidation.some(n=>n.id==='verification'));
 assert.throws(()=>projectGenesisWorld('project',{...report,evaluations:99}));
});

test('dependency metadata changes invalidate unchanged downstream conclusions',()=>{
 const sha='a'.repeat(64),other='b'.repeat(64);
 const source={id:'source',kind:'input',sha256:sha,dependencies:[]};
 const alternative={id:'alternative',kind:'input',sha256:other,dependencies:[]};
 const model={id:'model',kind:'model',sha256:sha,dependencies:[{id:'source',sha256:sha}]};
 const result={id:'result',kind:'result',sha256:other,dependencies:[{id:'model',sha256:sha}]};
 const conclusion={id:'conclusion',kind:'claim',sha256:sha,dependencies:[{id:'result',sha256:other}]};
 const previous={projectId:'p',nodes:[source,alternative,model,result,conclusion]};
 const next={projectId:'p',nodes:[source,alternative,{...model,dependencies:[{id:'alternative',sha256:other}]},result,conclusion]};
 const delta=compareWorldStates(previous,next);
 assert.deepEqual(delta.requiresRevalidation.map(n=>n.id),['conclusion','result']);
});
