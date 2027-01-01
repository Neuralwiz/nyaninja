import test from 'node:test';
import assert from 'node:assert/strict';
import { createMissionInertiaController } from '../src/core/mission-inertia-controller.mjs';
const config={deepThreshold:2.5,freezeThreshold:5};
const event=(key,scope='rev:1',transition='STAGNATED')=>({tool:'terminal_exec',actionFingerprint:key.repeat(64),failure:'NO_NEW_EVIDENCE',scope,transition});
const step=(c,key,t,scope,transition)=>c.observe({nowMs:t,transitions:[event(key,scope,transition)]});
test('A B A B requests alternative probe across checkpoint',()=>{
 let c=createMissionInertiaController(null,config);
 step(c,'a',1000);step(c,'b',2000);step(c,'a',3000);
 c=createMissionInertiaController(c.snapshot(),config);
 const [d]=step(c,'b',4000);
 assert.equal(d.reason,'oscillation_requires_a_distinct_probe');
 assert.equal(d.allowed,true);
});
test('verified progress breaks oscillation sequence',()=>{
 const c=createMissionInertiaController(null,config);
 step(c,'a',1000);step(c,'b',2000);step(c,'a',3000);
 step(c,'a',3500,'rev:1','PROGRESSED');
 assert.notEqual(step(c,'b',4000)[0].reason,'oscillation_requires_a_distinct_probe');
});
test('different revisions and expired events do not form oscillation',()=>{
 const c=createMissionInertiaController(null,config);
 step(c,'a',1000);step(c,'b',2000,'rev:2');step(c,'a',3000);
 assert.notEqual(step(c,'b',4000,'rev:2')[0].reason,'oscillation_requires_a_distinct_probe');
 assert.notEqual(step(c,'b',200000)[0].reason,'oscillation_requires_a_distinct_probe');
});
