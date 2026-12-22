import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyAssetRevision} from '../src/asset3d/asset-verifier.mjs';
test('validator cannot pass missing evidence or changed bytes',async()=>{
 const bytes=new Uint8Array([1,2,3]),graphJson='{}';
 const sha=async b=>Buffer.from(await crypto.subtle.digest('SHA-256',b)).toString('hex');
 const candidate={bytes,graphJson,revision:{glbSha256:await sha(bytes),graphSha256:await sha(new TextEncoder().encode(graphJson))}};
 assert.equal((await verifyAssetRevision(candidate)).status,'not_run');
 assert.equal((await verifyAssetRevision(candidate,async()=>({issues:{numErrors:1}}))).status,'failed');
 assert.equal((await verifyAssetRevision(candidate,async()=>({issues:{numErrors:0,truncated:true}}))).status,'not_run');
 assert.equal((await verifyAssetRevision(candidate,async()=>({issues:{numErrors:0}}))).status,'passed');
 const mutated=await verifyAssetRevision(candidate,async input=>{input[0]=9;return {issues:{numErrors:0}};});
 assert.deepEqual(mutated,{status:'failed',reason:'validator_mutated_bytes'});
 assert.equal(bytes[0],1);
 bytes[0]=4;
 assert.equal((await verifyAssetRevision(candidate,async()=>({issues:{numErrors:0}}))).status,'failed');
});
