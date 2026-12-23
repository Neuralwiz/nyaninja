import test from 'node:test';
import assert from 'node:assert/strict';
import {buildWorldState,compareWorldStates} from '../src/core/genesis-world-state.mjs';
const a='a'.repeat(64),b='b'.repeat(64);
const input={projectId:'robot',nodes:[{id:'geometry',kind:'asset',sha256:a,dependencies:[]},{id:'simulation',kind:'experiment',sha256:a,dependencies:[{id:'geometry',sha256:a}]},{id:'conclusion',kind:'evidence',sha256:a,dependencies:[{id:'simulation',sha256:a}]}]};
test('geometry revision invalidates downstream experiment and conclusion',()=>{
 const next={...input,nodes:input.nodes.map(n=>n.id==='geometry'?{...n,sha256:b}:n)};
 const r=compareWorldStates(input,next);
 assert.deepEqual(r.changed,['geometry']);
 assert.deepEqual(r.requiresRevalidation.map(n=>n.id),['conclusion','simulation']);
 assert.equal(buildWorldState(input).worldSha256,buildWorldState({...input,nodes:[...input.nodes].reverse()}).worldSha256);
});
test('reject cycles and mark missing dependencies stale',()=>{
 assert.throws(()=>buildWorldState({...input,nodes:[{...input.nodes[0],dependencies:[{id:'geometry',sha256:a}]}]}),/CYCLE/);
 assert.equal(buildWorldState({...input,nodes:input.nodes.slice(1)}).nodes[0].status,'stale');
});

test('updated dependency declaration does not validate unchanged downstream evidence',()=>{
 const next={...input,nodes:input.nodes.map(n=>n.id==='geometry'?{...n,sha256:b}:n.id==='simulation'?{...n,dependencies:[{id:'geometry',sha256:b}]}:n)};
 const r=compareWorldStates(input,next);
 assert.deepEqual(r.changed,['geometry','simulation']);
 assert.deepEqual(r.requiresRevalidation.map(n=>n.id),['conclusion']);
 assert.equal(r.executionAuthorized,false);
});
