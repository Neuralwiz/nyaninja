import test from 'node:test';
import assert from 'node:assert/strict';
import {createMotionClock} from '../src/asset3d/motion-clock.mjs';
test('fixed steps are independent of frame partition within catch-up budget',()=>{
 const run=frames=>{const c=createMotionClock();const ticks=[];c.play();for(const dt of frames)c.advance(dt,s=>ticks.push(s.tick));return ticks;};
 assert.deepEqual(run(Array(60).fill(1/60)),run(Array(30).fill(1/30)));
 assert.equal(run(Array(60).fill(1/60)).length,120);
});
test('pause, seek and overload are explicit',()=>{
 const c=createMotionClock({hz:120,maxCatchUp:8});
 assert.equal(c.advance(1,()=>assert.fail()).tick,0);
 c.seek(240);c.play();
 const result=c.advance(1,()=>{});
 assert.equal(result.tick,248);assert.equal(result.droppedTicks,112);
 c.pause();assert.equal(c.advance(.1,()=>assert.fail()).tick,248);
 assert.throws(()=>c.seek(-1));
 assert.throws(()=>c.advance(NaN,()=>{}));
});
