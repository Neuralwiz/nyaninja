import test from 'node:test';
import assert from 'node:assert/strict';
import {composeMissionOutcomeVerification} from '../src/core/mission-outcome-verification.mjs';
test('successful transport does not hide failed or incomplete tool outcomes',()=>{
 const receipts=['failed','not_run','passed'].map(status=>({kind:'tool',status:'ok',output:{status}}));
 const result=composeMissionOutcomeVerification({receipts});
 assert.deepEqual(result.observedReality,{toolReceiptCount:3,successfulTools:1,unknownTools:1,failedTools:1});
 assert.equal(result.recoveryNeeded,true);
 assert.equal(result.outcomeVerification,'not_run');
});
