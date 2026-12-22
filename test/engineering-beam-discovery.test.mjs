import test from 'node:test';
import assert from 'node:assert/strict';
import {runBeamDiscovery} from '../src/core/engineering-beam-discovery.mjs';
const input={conditions:{lengthM:1,loadN:100,youngPa:70e9,densityKgM3:2700,maxStressPa:100e6,maxDeflectionM:.01},baseline:{id:'base',widthM:.04,heightM:.08},candidates:[{id:'lighter',widthM:.02,heightM:.08}],axes:[{metric:'massKg',unit:'kg',min:0,max:10,bins:4},{metric:'deflectionM',unit:'m',min:0,max:.01,bins:4}]};
test('solver results feed atlas and baseline comparison without model supplied scores',()=>{
 const r=runBeamDiscovery(input);
 assert.equal(r.feedback[0].improved,true);
 assert.equal(r.atlas.evaluated,2);
 assert.equal(r.atlas.cells[0].elite.evidenceSha256,r.screening.evidenceSha256);
 assert.equal(r.feedbackSha256,runBeamDiscovery(input).feedbackSha256);
 assert.throws(()=>runBeamDiscovery({...input,axes:[{...input.axes[0],unit:'m'},input.axes[1]]}));
});
