import test from 'node:test';
import assert from 'node:assert/strict';
import {createSubNinjaBridge} from '../src/patterns/subninja-bridge.mjs';
test('parallel specialists receive separate evidence copies', async () => {
  const bridge = createSubNinjaBridge({
    patternEngine: {getPattern:()=>({id:'p'}),recordChallenge:async()=>({id:'r'})},
    specialists: [
      {id:'mutator',challenge:async({context})=>{context.nested.value=99;return {summary:'changed local copy'};}},
      {id:'observer',challenge:async({context})=>({summary:String(context.nested.value)})}
    ]
  });
  const context={nested:{value:1}};
  const result=await bridge.challenge({runId:'run',patternId:'p',context});
  assert.equal(result.results[1].findings.summary,'1');
  assert.equal(context.nested.value,1);
});
