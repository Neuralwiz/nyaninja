import test from 'node:test';
import assert from 'node:assert/strict';
import {createProgressLedger,stepHasNewObservation} from '../src/core/progress-ledger.mjs';
test('duplicate evidence with new arguments is not a new observation',()=>{
 assert.equal(stepHasNewObservation([{transition:'STAGNATED',repeated:false,evidenceRepeated:true}]),false);
 assert.equal(stepHasNewObservation([{transition:'INSUFFICIENT_EVIDENCE',repeated:false}]),false);
 assert.equal(stepHasNewObservation([{transition:'SHIFTED',repeated:true}]),true);
 assert.equal(stepHasNewObservation([{transition:'PROGRESSED',repeated:true}]),true);
 assert.equal(stepHasNewObservation([{transition:'STAGNATED',repeated:false,evidenceRepeated:false}]),true);
});
test('source identity survives checkpoint and changes with commit',()=>{
 const receipt=(query,commitSha)=>({kind:'tool',name:'github_inspect_source',status:'ok',input:{query},output:{status:'ok',sourceRead:true,repository:'owner/repo',path:'src/a.mjs',commitSha,content:'export const a=1;'}});
 let ledger=createProgressLedger();
 assert.equal(ledger.observeStep([receipt('first','a'.repeat(40))]).progressed,true);
 ledger=createProgressLedger(ledger.snapshot());
 const duplicate=ledger.observeStep([receipt('second','a'.repeat(40))]);
 assert.equal(duplicate.transitions[0].evidenceRepeated,true);
 assert.equal(stepHasNewObservation(duplicate.transitions),false);
 assert.equal(ledger.observeStep([receipt('second','b'.repeat(40))]).progressed,true);
});
