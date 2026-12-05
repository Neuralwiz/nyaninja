import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyGameplayContract } from '../src/core/gameplay-contract.mjs';

const digest='a'.repeat(64);
test('gameplay contract independently verifies movement, combat, collision and progression deltas',()=>{
  const before={player:{x:0,y:0},combat:{attacks:0,damageDealt:0},collisions:{count:0},progression:{xp:0,level:1}};
  const after={player:{x:4,y:0},combat:{attacks:1,damageDealt:12},collisions:{count:2},progression:{xp:25,level:1}};
  const result=verifyGameplayContract({before,after,artifactDigest:digest});
  assert.equal(result.status,'passed');
  assert.deepEqual(result.checks.map(item=>item.status),['passed','passed','passed','passed']);
});
test('gameplay contract fails a mechanic with no observed state transition',()=>{
  const state={player:{x:0,y:0},combat:{attacks:0},collisions:{count:0},progression:{xp:0}};
  const result=verifyGameplayContract({before:state,after:state,artifactDigest:digest});
  assert.equal(result.status,'failed');
  assert.equal(result.failed,4);
});
test('missing telemetry is not_run, never a false pass',()=>{
  const result=verifyGameplayContract({before:null,after:null,artifactDigest:digest});
  assert.equal(result.status,'not_run');
  assert.equal(result.notRun,4);
});
test('mechanic requests and artifact identity are validated',()=>{
  assert.throws(()=>verifyGameplayContract({before:{},after:{},mechanics:['movement','movement'],artifactDigest:digest}),/GAMEPLAY_CONTRACT_MECHANICS_INVALID/);
  assert.throws(()=>verifyGameplayContract({before:{},after:{},artifactDigest:'bad'}),/GAMEPLAY_CONTRACT_ARTIFACT_DIGEST_INVALID/);
});

test('missing mechanic telemetry is not_run, while an observed but unchanged counter is failed',()=>{
  const absent=verifyGameplayContract({before:{},after:{},mechanics:['combat'],artifactDigest:digest});
  assert.equal(absent.status,'not_run');
  assert.equal(absent.checks[0].reason,'GAMEPLAY_TELEMETRY_FIELD_UNAVAILABLE');
  const unchanged=verifyGameplayContract({
    before:{combat:{attacks:0}},after:{combat:{attacks:0}},mechanics:['combat'],artifactDigest:digest
  });
  assert.equal(unchanged.status,'failed');
  assert.equal(unchanged.checks[0].reason,'GAMEPLAY_INVARIANT_NOT_OBSERVED');
});
