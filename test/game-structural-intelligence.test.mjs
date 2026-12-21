import test from 'node:test';
import assert from 'node:assert/strict';
import {compareGameStructure} from '../src/core/game-structural-intelligence.mjs';
test('cosmetic changes do not imply structural novelty',()=>{
 const a={title:'A',mechanics:[{rules:[{op:'move',speed:2}]}]};
 const b={title:'B',mechanics:[{rules:[{speed:2,op:'move',description:'new'}]}]};
 assert.equal(compareGameStructure(a,b).dimensions.mechanics.distance,0);
});
test('different component types remain distinct',()=>{
 const a={entities:[{components:{health:{value:1}}}]};
 const b={entities:[{components:{mana:{value:1}}}]};
 assert.equal(compareGameStructure(a,b).dimensions.components.distance,1);
});
test('missing evidence is unknown',()=>{
 assert.equal(compareGameStructure({},{}).status,'unknown');
 assert.equal(compareGameStructure({}, {mechanics:[{rules:[{op:'move'}]}]}).dimensions.mechanics.distance,null);
});

test('continuation reports retained and added mechanics without imposing novelty',()=>{
 const a={mechanics:[{rules:[{op:'move'}]}]};
 const b={mechanics:[{rules:[{op:'move'},{op:'jump'}]}]};
 const result=compareGameStructure(a,b);
 assert.equal(result.advisory,true);
 assert.deepEqual(result.dimensions.mechanics,{distance:0.5,leftCount:1,rightCount:2,sharedCount:1,addedCount:1,removedCount:0,evidence:'comparable'});
 assert.equal(result.dimensions.verbs.evidence,'missing');
 assert.equal(compareGameStructure({},b).dimensions.mechanics.evidence,'one_sided');
});
