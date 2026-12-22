import test from 'node:test';
import assert from 'node:assert/strict';
import {runBeamScreening} from '../src/core/engineering-beam-tool.mjs';
import {verifyBeamResult} from '../src/core/genesis-beam-verifier.mjs';
test('separate formula checker detects corrupted mass, stress and feasibility',()=>{
 const conditions={lengthM:1,loadN:100,youngPa:70e9,densityKgM3:2700,maxStressPa:100e6,maxDeflectionM:.01};
 const r=runBeamScreening({...conditions,candidates:[{id:'a',widthM:.02,heightM:.08}]}).results[0];
 assert.equal(verifyBeamResult(conditions,r).passed,true);
 for(const metric of ['massKg','stressPa','deflectionM'])assert.equal(verifyBeamResult(conditions,{...r,[metric]:r[metric]*1.1}).passed,false);
 assert.equal(verifyBeamResult(conditions,{...r,feasible:!r.feasible}).passed,false);
});
