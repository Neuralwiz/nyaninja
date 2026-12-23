import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyGameplayContract } from '../src/core/gameplay-contract.mjs';

test('depth-only motion is recognized across supported spatial telemetry shapes', () => {
  for (const [before, after] of [
    [{player:{z:0}}, {player:{z:2}}],
    [{player:{position:{z:0}}}, {player:{position:{z:2}}}],
    [{player:{world:[0,0,0]}}, {player:{world:[0,0,2]}}]
  ]) {
    const run = (end) => verifyGameplayContract({before,after:end,mechanics:['movement'],artifactDigest:'a'.repeat(64)});
    assert.equal(run(after).status,'passed');
    assert.equal(run(before).status,'failed');
  }
});
