import test from 'node:test';
import assert from 'node:assert/strict';
import {createProgressLedger} from '../src/core/progress-ledger.mjs';
test('same source evidence is not progress after changing arguments or resuming',()=>{
 const receipt={kind:'tool',name:'github_inspect_source',status:'ok',input:{repository:'owner/repo',path:'a.js',ref:'main'},output:{commitSha:'abc',startLine:1,endLine:1,content:'export const a=1;'}};
 const ledger=createProgressLedger();
 assert.equal(ledger.observeStep([receipt]).progressed,true);
 const resumed=createProgressLedger(ledger.snapshot());
 assert.equal(resumed.observeStep([{...receipt,input:{...receipt.input,ref:'abc'}}]).progressed,false);
 assert.equal(resumed.observeStep([{...receipt,output:{...receipt.output,commitSha:'def'}}]).progressed,true);
});

test('distinct mutations with source-shaped results are not deduplicated',()=>{
 const ledger=createProgressLedger();
 const receipt={kind:'tool',name:'workspace_edit',status:'ok',input:{path:'a.js',operation:'first'},output:{repository:'owner/repo',path:'a.js',commitSha:'abc',content:'same'}};
 assert.equal(ledger.observeStep([receipt]).progressed,true);
 assert.equal(ledger.observeStep([{...receipt,input:{...receipt.input,operation:'second'}}]).progressed,true);
});
