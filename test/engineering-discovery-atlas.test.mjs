import test from 'node:test';
import assert from 'node:assert/strict';
import {buildDiscoveryAtlas} from '../src/core/engineering-discovery-atlas.mjs';
const sha='a'.repeat(64);
const input={experimentSha256:sha,objective:'min',axes:[{metric:'mass',unit:'kg',min:0,max:10,bins:2},{metric:'deflection',unit:'mm',min:0,max:10,bins:2}],candidates:[{id:'a',evidenceSha256:sha,coordinates:[1,1],score:2,feasible:true},{id:'b',evidenceSha256:sha,coordinates:[1,1],score:1,feasible:true},{id:'c',evidenceSha256:sha,coordinates:[10,10],score:3,feasible:true},{id:'d',evidenceSha256:sha,coordinates:[8,1],score:0,feasible:false}]};
test('retain feasible elites and leave unknown cells empty',()=>{
 const r=buildDiscoveryAtlas(input);
 assert.equal(r.occupied,2);
 assert.equal(r.excluded,1);
 assert.deepEqual(r.cells.map(c=>c.elite.id),['b','c']);
 assert.equal(r.sourceVerification,'not_run');
 assert.equal(r.atlasSha256,buildDiscoveryAtlas({...input,candidates:[...input.candidates].reverse()}).atlasSha256);
 assert.throws(()=>buildDiscoveryAtlas({...input,candidates:[input.candidates[0],input.candidates[0]]}));
});
