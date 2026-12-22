import test from 'node:test';
import assert from 'node:assert/strict';
import {planDiscoveryExperiments} from '../src/core/engineering-curiosity.mjs';
const sha='a'.repeat(64),atlasInput={experimentSha256:sha,objective:'min',axes:[{metric:'x',unit:'m',min:0,max:1,bins:2},{metric:'y',unit:'m',min:0,max:1,bins:2}],candidates:[{id:'base',evidenceSha256:sha,coordinates:[0,0],score:1,feasible:true}]};
const p={id:'a',designSha256:sha,protocolSha256:sha,costMicros:10,uncertainty:1,informationValue:1,targetCell:[1,1]};
test('novel experiment wins, budget and replay are bounded',()=>{
 const args={atlasInput,proposals:[{...p,id:'b',targetCell:[0,0]},p],budgetMicros:10};
 const r=planDiscoveryExperiments(args);
 assert.equal(r.selected[0].id,'a');
 assert.equal(r.estimatedSpendMicros,10);
 assert.equal(r.executionAuthorized,false);
 assert.equal(r.deferred[0].reason,'duplicate_or_attempted');
 assert.equal(planDiscoveryExperiments({...args,attemptedFingerprints:[r.selected[0].fingerprint]}).selected.length,0);
 assert.equal(planDiscoveryExperiments({...args,budgetMicros:0}).selected.length,0);
 assert.equal(r.planSha256,planDiscoveryExperiments({...args,proposals:[...args.proposals].reverse()}).planSha256);
});
