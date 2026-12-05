import test from 'node:test';
import assert from 'node:assert/strict';
import {createVerificationReceipt,verifyReceipt} from '../src/verification/receipt.mjs';
const hash='a'.repeat(64);
test('unexecuted checks cannot be marked passed',()=>{
 const receipt=createVerificationReceipt({sourceSha256:hash,candidateSha256:hash,checks:[{id:'unit',kind:'test',status:'passed',executed:false,exitCode:0}]});
 assert.equal(receipt.checks[0].status,'not_run'); assert.equal(receipt.overall,'not_run'); assert.equal(verifyReceipt(receipt),true);
});
test('receipt binds hashes and execution; tampering is detected',()=>{
 const receipt=createVerificationReceipt({sourceSha256:hash,candidateSha256:'b'.repeat(64),checks:[
  {id:'unit',kind:'test',status:'passed',executed:true,exitCode:0,argv:['node','--test']},
  {id:'build',kind:'build',status:'passed',executed:true,exitCode:0,argv:['npm','run','build']}
 ]});
 assert.equal(receipt.overall,'passed'); assert.equal(verifyReceipt(receipt),true);
 receipt.checks[0].exitCode=1; assert.equal(verifyReceipt(receipt),false);
});
