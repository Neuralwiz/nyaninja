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


test('score and restart can be proven from intermediate snapshots even when restart resets the score',()=>{
  const before={player:{x:0,y:0},score:{value:0},collisions:{count:0},game:{restartCount:0}};
  const afterRestart={player:{x:0,y:0},score:{value:0},collisions:{count:1},game:{restartCount:1}};
  const afterFoodAndCollision={player:{x:4,y:0},score:{value:1},collisions:{count:1},game:{restartCount:0}};
  const result=verifyGameplayContract({
    before,after:afterRestart,snapshots:[afterFoodAndCollision],
    mechanics:['movement','collision','score','restart'],artifactDigest:digest
  });
  assert.equal(result.status,'passed');
  assert.deepEqual(result.checks.map(item=>item.mechanic),['movement','collision','score','restart']);
  assert.deepEqual(result.checks.map(item=>item.status),['passed','passed','passed','passed']);
});

test('restart requires both an incremented restart counter and a gameplay value restored after changing',()=>{
  const before={game:{restartCount:0},score:{value:0},player:{x:0,y:0}};
  const during={game:{restartCount:0},score:{value:3},player:{x:4,y:0}};
  const after={game:{restartCount:1},score:{value:0},player:{x:0,y:0}};
  const result=verifyGameplayContract({
    before,after,snapshots:[during],mechanics:['restart'],artifactDigest:digest
  });
  assert.equal(result.status,'passed');
  assert.equal(result.checks[0].evidence.signal,'game.restartCount');
  assert.equal(result.checks[0].evidence.resetSignal,'score.value');
});

test('restart counter increment alone cannot prove that the game actually restarted',()=>{
  const before={game:{restartCount:0},score:{value:0},player:{x:0,y:0}};
  const during={game:{restartCount:0},score:{value:3},player:{x:4,y:0}};
  const after={game:{restartCount:1},score:{value:3},player:{x:4,y:0}};
  const result=verifyGameplayContract({
    before,after,snapshots:[during],mechanics:['restart'],artifactDigest:digest
  });
  assert.equal(result.status,'failed');
  assert.equal(result.checks[0].reason,'GAMEPLAY_RESTART_STATE_NOT_RESET');
});

test('restart stays not_run when no resettable gameplay telemetry is exposed',()=>{
  const before={game:{restartCount:0}};
  const after={game:{restartCount:1}};
  const result=verifyGameplayContract({before,after,mechanics:['restart'],artifactDigest:digest});
  assert.equal(result.status,'not_run');
  assert.equal(result.checks[0].reason,'GAMEPLAY_RESTART_RESET_TELEMETRY_UNAVAILABLE');
});


test('restart proof uses pre-click gameplay and the immediate post-click reset, not later gameplay ticks',()=>{
  const before={game:{restartCount:0},score:{value:0},player:{x:0,y:0}};
  const during={game:{restartCount:0},score:{value:2},player:{x:2,y:0}};
  const immediatelyAfterRestart={game:{restartCount:1},score:{value:0},player:{x:0,y:0}};
  const laterTick={game:{restartCount:1},score:{value:0},player:{x:1,y:0}};
  const result=verifyGameplayContract({
    before,after:laterTick,restartAfter:immediatelyAfterRestart,snapshots:[during],
    mechanics:['restart'],artifactDigest:digest
  });
  assert.equal(result.status,'passed');
  assert.equal(result.checks[0].evidence.resetSignal,'score.value');
});

test('post-restart gameplay cannot be reused as evidence that the game changed before restart',()=>{
  const before={game:{restartCount:0},score:{value:0},player:{x:0,y:0}};
  const immediatelyAfterRestart={game:{restartCount:1},score:{value:0},player:{x:0,y:0}};
  const laterTick={game:{restartCount:1},score:{value:0},player:{x:1,y:0}};
  const result=verifyGameplayContract({
    before,after:laterTick,restartAfter:immediatelyAfterRestart,snapshots:[],
    mechanics:['restart'],artifactDigest:digest
  });
  assert.equal(result.status,'failed');
  assert.equal(result.checks[0].reason,'GAMEPLAY_RESTART_STATE_NOT_RESET');
});

test('open-vocabulary mechanics are retained as not_run until a trusted evaluator exists', () => {
  const before = { progression: { xp: 0 } };
  const after = { progression: { xp: 10 } };
  const result = verifyGameplayContract({
    before, after, mechanics: ['fishing'], artifactDigest: digest
  });
  assert.equal(result.status, 'not_run');
  assert.deepEqual(result.checks, [{
    mechanic: 'fishing', status: 'not_run', reason: 'GAMEPLAY_MECHANIC_VERIFIER_UNAVAILABLE'
  }]);
});

test('trusted project-specific evaluators can prove custom mechanics with bounded evidence', () => {
  const before = { fishing: { catches: 0 } };
  const after = { fishing: { catches: 1 } };
  const mechanicEvaluators = new Map([['fishing', ({ before, after }) => ({
    status: after.fishing.catches > before.fishing.catches ? 'passed' : 'failed',
    evidence: { signal: 'fishing.catches', before: before.fishing.catches, after: after.fishing.catches },
    reason: 'FISHING_CATCH_NOT_OBSERVED'
  })]]);
  const result = verifyGameplayContract({
    before, after, mechanics: ['fishing'], mechanicEvaluators, artifactDigest: digest
  });
  assert.equal(result.status, 'passed');
  assert.deepEqual(result.checks[0], {
    mechanic: 'fishing', status: 'passed',
    evidence: { signal: 'fishing.catches', before: 0, after: 1 }
  });
});

test('custom mechanics never inherit a built-in progression heuristic or trust invalid evaluators', () => {
  const result = verifyGameplayContract({
    before: { progression: { xp: 0 } }, after: { progression: { xp: 50 } },
    mechanics: ['spellcraft'], artifactDigest: digest
  });
  assert.equal(result.status, 'not_run');
  assert.throws(() => verifyGameplayContract({
    before: {}, after: {}, mechanics: ['fishing'], mechanicEvaluators: {}, artifactDigest: digest
  }), /GAMEPLAY_CONTRACT_EVALUATORS_INVALID/);
  assert.throws(() => verifyGameplayContract({
    before: {}, after: {}, mechanics: ['fishing skill'], artifactDigest: digest
  }), /GAMEPLAY_CONTRACT_MECHANICS_INVALID/);
});

test('open-vocabulary mechanic lists are bounded to 24 unique identifiers', () => {
  const mechanics = Array.from({ length: 24 }, (_, index) => 'mechanic_' + String(index).padStart(2, '0'));
  const accepted = verifyGameplayContract({
    before: {}, after: {}, mechanics, artifactDigest: digest
  });
  assert.equal(accepted.checks.length, 24);
  assert.equal(accepted.notRun, 24);
  assert.throws(() => verifyGameplayContract({
    before: {}, after: {}, mechanics: [...mechanics, 'mechanic_24'], artifactDigest: digest
  }), /GAMEPLAY_CONTRACT_MECHANICS_INVALID/);
});
