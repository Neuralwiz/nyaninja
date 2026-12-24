import test from 'node:test';
import assert from 'node:assert/strict';
import {composeMissionOutcomeVerification} from '../src/core/mission-outcome-verification.mjs';
test('successful transport does not hide failed or incomplete tool outcomes',()=>{
 const receipts=['failed','not_run','passed'].map(status=>({kind:'tool',status:'ok',output:{status}}));
 const result=composeMissionOutcomeVerification({receipts});
 assert.equal(result.observedReality.toolReceiptCount,3);
 assert.equal(result.observedReality.successfulTools,1);
 assert.equal(result.observedReality.unknownTools,1);
 assert.equal(result.observedReality.failedTools,1);
 assert.equal(result.recoveryNeeded,true);
 assert.equal(result.outcomeVerification,'not_run');
});
