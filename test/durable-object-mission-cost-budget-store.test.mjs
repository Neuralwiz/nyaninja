import test from 'node:test';
import assert from 'node:assert/strict';
import { createDurableObjectMissionCostBudgetStore } from '../src/core/durable-object-mission-cost-budget-store.mjs';

function storage() {
  const rows = new Map();
  return {
    transactionSync(callback) { return callback(); },
    kv: {
      get(key) { return rows.has(key) ? structuredClone(rows.get(key)) : undefined; },
      put(key, value) { rows.set(key, structuredClone(value)); }
    }
  };
}
const id = value => `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`;

test('new mission model budgets default to ten US dollars', () => {
  const store = createDurableObjectMissionCostBudgetStore({ storage: storage() });
  assert.equal(store.get({ missionId: 'mission-default' }).budgetMicroUsd, 10_000_000);
});

test('deployment budget defaults apply to new Missions without rewriting persisted ceilings', () => {
  const db = storage();
  const original = createDurableObjectMissionCostBudgetStore({ storage: db, budgetMicroUsd: 5_000_000 });
  original.reserve({ missionId: 'mission-existing', reservationId: id(90) });
  const tightened = createDurableObjectMissionCostBudgetStore({ storage: db, budgetMicroUsd: 1_000_000 });
  assert.equal(tightened.get({ missionId: 'mission-existing' }).budgetMicroUsd, 5_000_000);
  assert.equal(tightened.reserve({ missionId: 'mission-new', reservationId: id(92) }).reserved, true);
  assert.equal(tightened.get({ missionId: 'mission-new' }).budgetMicroUsd, 1_000_000);
  const later = createDurableObjectMissionCostBudgetStore({ storage: db, budgetMicroUsd: 5_000_000 });
  assert.equal(later.get({ missionId: 'mission-existing' }).budgetMicroUsd, 5_000_000);
  assert.equal(later.get({ missionId: 'mission-new' }).budgetMicroUsd, 1_000_000);
});

test('mission model spend reservations are atomic, isolated and idempotent', () => {
  const db = storage();
  const first = createDurableObjectMissionCostBudgetStore({ storage: db, budgetMicroUsd: 300_000, reservationMicroUsd: 150_000 });
  const second = createDurableObjectMissionCostBudgetStore({ storage: db, budgetMicroUsd: 300_000, reservationMicroUsd: 150_000 });
  assert.equal(first.reserve({ missionId: 'mission-a', reservationId: id(1) }).reserved, true);
  const replayed = second.reserve({ missionId: 'mission-a', reservationId: id(1) });
  assert.equal(replayed.duplicate, true);
  assert.equal(replayed.reserved, false, 'a duplicate reservation id must not authorize a second paid dispatch');
  assert.equal(replayed.reason, 'MISSION_COST_RESERVATION_DUPLICATE');
  assert.equal(second.reserve({ missionId: 'mission-a', reservationId: id(2) }).reserved, true);
  assert.equal(first.reserve({ missionId: 'mission-a', reservationId: id(3) }).reason, 'MISSION_COST_CEILING_EXCEEDED');
  assert.equal(first.get({ missionId: 'mission-b' }).reservedMicroUsd, 0);
});

test('reservation larger than the Mission ceiling is a budget refusal, not malformed input', () => {
  const store = createDurableObjectMissionCostBudgetStore({
    storage: storage(), budgetMicroUsd: 100_000, reservationMicroUsd: 50_000
  });
  const result = store.reserve({ missionId: 'mission-small', reservationId: id(91), amountMicroUsd: 150_000 });
  assert.equal(result.reserved, false);
  assert.equal(result.reason, 'MISSION_COST_CEILING_EXCEEDED');
  assert.equal(result.budget.reservedMicroUsd, 0);
  assert.equal(result.budget.spentMicroUsd, 0);
});

test('settlement reconciles actual provider spend and cannot be applied twice', () => {
  const store = createDurableObjectMissionCostBudgetStore({ storage: storage(), budgetMicroUsd: 500_000, reservationMicroUsd: 150_000 });
  store.reserve({ missionId: 'mission-a', reservationId: id(4) });
  const settled = store.settle({ missionId: 'mission-a', reservationId: id(4), actualMicroUsd: 42_000, costSource: 'provider' });
  assert.equal(settled.settled, true);
  assert.equal(settled.budget.spentMicroUsd, 42_000);
  assert.equal(settled.budget.reservedMicroUsd, 0);
  assert.equal(store.settle({ missionId: 'mission-a', reservationId: id(4), actualMicroUsd: 42_000 }).duplicate, true);
  assert.equal(store.get({ missionId: 'mission-a' }).spentMicroUsd, 42_000);
});

test('unknown crashed calls expire as conservative spend and cannot later be refunded', () => {
  let now = 1_000;
  const store = createDurableObjectMissionCostBudgetStore({
    storage: storage(), budgetMicroUsd: 300_000, reservationMicroUsd: 150_000,
    reservationTtlMs: 30_000, now: () => now
  });
  store.reserve({ missionId: 'mission-a', reservationId: id(5) });
  now += 30_001;
  const budget = store.get({ missionId: 'mission-a' });
  assert.equal(budget.spentMicroUsd, 150_000);
  assert.equal(budget.reservedMicroUsd, 0);
  assert.equal(store.settle({ missionId: 'mission-a', reservationId: id(5), actualMicroUsd: 0 }).duplicate, true);
});

test('late settlement after reservation expiry is rejected and concurrent missions cannot cross-spend', () => {
  let now = 10_000;
  const db = storage();
  const store = createDurableObjectMissionCostBudgetStore({
    storage: db, budgetMicroUsd: 150_000, reservationMicroUsd: 150_000,
    reservationTtlMs: 30_000, now: () => now
  });
  store.reserve({ missionId: 'mission-a', reservationId: id(6) });
  now += 30_001;
  const result = store.settle({ missionId: 'mission-a', reservationId: id(6), actualMicroUsd: 1 });
  assert.equal(result.settled, false);
  assert.equal(result.reason, 'MISSION_COST_RESERVATION_EXPIRED');
  assert.equal(result.budget.spentMicroUsd, 150_000);
  assert.equal(store.reserve({ missionId: 'mission-a', reservationId: id(7) }).reserved, false);
});

test('an owner continuation migrates a legacy ceiling once without resetting spend', () => {
  const db = storage();
  const store = createDurableObjectMissionCostBudgetStore({ storage: db, budgetMicroUsd: 1_000_000 });
  store.reserve({ missionId: 'mission-askvakt', reservationId: id(201), amountMicroUsd: 229_900 });
  store.settle({ missionId: 'mission-askvakt', reservationId: id(201), actualMicroUsd: 229_900, costSource: 'provider' });
  assert.equal(store.get({ missionId: 'mission-askvakt' }).remainingMicroUsd, 770_100);
  assert.equal(store.reserve({ missionId: 'mission-askvakt', reservationId: id(202), amountMicroUsd: 800_800 }).reason, 'MISSION_COST_CEILING_EXCEEDED');
  const upgraded = createDurableObjectMissionCostBudgetStore({ storage: db, budgetMicroUsd: 2_000_000 });
  const raised = upgraded.continueOwnerRun({ missionId: 'mission-askvakt', grantKey: 'run-askvakt-1' });
  assert.equal(raised.raised, true);
  assert.equal(raised.budget.budgetMicroUsd, 2_000_000);
  assert.equal(raised.budget.spentMicroUsd, 229_900);
  assert.equal(raised.budget.remainingMicroUsd, 1_770_100);
  assert.equal(upgraded.reserve({ missionId: 'mission-askvakt', reservationId: id(203), amountMicroUsd: 800_800 }).reserved, true);
  const replay = upgraded.continueOwnerRun({ missionId: 'mission-askvakt', grantKey: 'run-askvakt-1' });
  assert.equal(replay.raised, false);
  assert.equal(replay.reason, 'MISSION_COST_OWNER_GRANT_USED');
  assert.equal(replay.budget.budgetMicroUsd, 2_000_000);
  for (let grant = 2; grant <= 12; grant++) upgraded.continueOwnerRun({ missionId: 'mission-askvakt', grantKey: 'run-askvakt-' + grant });
  const capped = upgraded.continueOwnerRun({ missionId: 'mission-askvakt', grantKey: 'run-askvakt-13' });
  assert.equal(capped.raised, false);
  assert.equal(capped.reason, 'MISSION_COST_CEILING_CAP');
  assert.equal(capped.budget.budgetMicroUsd, 2_000_000);
});

test('budget diagnostics distinguish conservative charges from provider charges', () => {
  let now = 1000;
  const store = createDurableObjectMissionCostBudgetStore({ storage: storage(), budgetMicroUsd: 500_000, reservationTtlMs: 30_000, now: () => now });
  store.reserve({ missionId: 'mission-a', reservationId: id(101) });
  store.settle({ missionId: 'mission-a', reservationId: id(101), actualMicroUsd: 20_000, costSource: 'provider' });
  store.reserve({ missionId: 'mission-a', reservationId: id(102) });
  now += 30_001;
  const budget = store.get({ missionId: 'mission-a' });
  assert.equal(budget.spentMicroUsd, 170_000);
  assert.equal(budget.uncertainSpentMicroUsd, 150_000);
  assert.equal(budget.remainingMicroUsd, 330_000);
});

test('explicit late provider evidence reconciles expiry once in either direction', () => {
  for (const actualMicroUsd of [30_000, 180_000]) {
    let now = 1000;
    const store = createDurableObjectMissionCostBudgetStore({ storage: storage(), budgetMicroUsd: 300_000, reservationTtlMs: 30_000, now: () => now });
    const input = { missionId: 'mission-a', reservationId: id(300) };
    store.reserve(input);
    now += 30_001;
    assert.equal(store.get(input).uncertainSpentMicroUsd, 150_000);
    assert.equal(store.settle({ ...input, actualMicroUsd: 0, costSource: 'estimate' }).duplicate, true);
    const settled = store.settle({ ...input, actualMicroUsd, costSource: 'provider', outcome: 'completed' });
    assert.equal(settled.settled, true);
    assert.equal(settled.budget.spentMicroUsd, actualMicroUsd);
    assert.equal(settled.budget.uncertainSpentMicroUsd, 0);
    assert.equal(store.settle({ ...input, actualMicroUsd: 0, costSource: 'provider' }).duplicate, true);
    assert.equal(store.get(input).spentMicroUsd, actualMicroUsd);
  }
});

test('unknown provider outcomes hold reserved spend until one idempotent reconcile', () => {
  const store = createDurableObjectMissionCostBudgetStore({ storage: storage(), budgetMicroUsd: 300_000 });
  const input = { missionId: 'mission-reconcile', reservationId: id(701) };
  store.reserve({ ...input, amountMicroUsd: 150_000 });
  const held = store.get(input);
  assert.equal(held.reservedMicroUsd, 150_000);
  assert.equal(held.spentMicroUsd, 0);
  store.settle({ ...input, actualMicroUsd: 150_000, costSource: 'conservative_estimate', outcome: 'unknown' });
  const unknown = store.get(input);
  assert.equal(unknown.reservedMicroUsd, 0);
  assert.equal(unknown.spentMicroUsd, 150_000);
  assert.equal(unknown.uncertainSpentMicroUsd, 150_000);
  assert.equal(store.settle({ ...input, actualMicroUsd: 0, costSource: 'estimate', outcome: 'completed' }).duplicate, true);
  assert.equal(store.get(input).spentMicroUsd, 150_000, 'missing usage must not refund unknown spend to zero');
  const lower = store.settle({ ...input, actualMicroUsd: 20_000, costSource: 'provider', outcome: 'completed' });
  assert.equal(lower.settled, true);
  assert.equal(lower.budget.spentMicroUsd, 20_000);
  assert.equal(store.settle({ ...input, actualMicroUsd: 180_000, costSource: 'provider', outcome: 'completed' }).duplicate, true);
  assert.equal(store.get(input).spentMicroUsd, 20_000);

  const high = { missionId: 'mission-reconcile-high', reservationId: id(702) };
  store.reserve({ ...high, amountMicroUsd: 150_000 });
  store.settle({ ...high, actualMicroUsd: 150_000, costSource: 'conservative_estimate', outcome: 'unknown' });
  const raised = store.settle({ ...high, actualMicroUsd: 180_000, costSource: 'provider', outcome: 'completed' });
  assert.equal(raised.budget.spentMicroUsd, 180_000);
  assert.equal(store.settle({ ...high, actualMicroUsd: 180_000, costSource: 'provider', outcome: 'completed' }).duplicate, true);
  assert.equal(store.get(high).spentMicroUsd, 180_000);
});

test('explicit unknown settlement reconciles later provider evidence exactly once', () => {
  for (const actualMicroUsd of [20_000, 180_000]) {
    const store = createDurableObjectMissionCostBudgetStore({ storage: storage(), budgetMicroUsd: 300_000 });
    const input = { missionId: 'mission-a', reservationId: id(401) };
    store.reserve(input);
    store.settle({ ...input, actualMicroUsd: 150_000, costSource: 'conservative_estimate', outcome: 'unknown' });
    assert.equal(store.get(input).uncertainSpentMicroUsd, 150_000);
    assert.equal(store.settle({ ...input, actualMicroUsd: 0, costSource: 'estimate' }).duplicate, true);
    assert.equal(store.settle({ ...input, actualMicroUsd: 0, costSource: 'provider', outcome: 'unknown' }).duplicate, true);
    const settled = store.settle({ ...input, actualMicroUsd, costSource: 'provider', outcome: 'completed' });
    assert.equal(settled.settled, true);
    assert.equal(settled.budget.spentMicroUsd, actualMicroUsd);
    assert.equal(settled.budget.uncertainSpentMicroUsd, 0);
    assert.equal(store.settle({ ...input, actualMicroUsd: 0, costSource: 'provider' }).duplicate, true);
    assert.equal(store.get(input).spentMicroUsd, actualMicroUsd);
  }
});

test('owner continuation migrates a persisted two-dollar mission to the new default without resetting spend',()=>{
 const db=storage();
 const old=createDurableObjectMissionCostBudgetStore({storage:db,budgetMicroUsd:2_000_000});
 const input={missionId:'mission-upgrade',reservationId:id(501)};
 old.reserve(input);old.settle({...input,actualMicroUsd:100_000,costSource:'provider'});
 const current=createDurableObjectMissionCostBudgetStore({storage:db});
 assert.equal(current.get(input).budgetMicroUsd,2_000_000);
 const grant=current.continueOwnerRun({missionId:input.missionId,grantKey:'owner-run-upgrade'});
 assert.equal(grant.raised,true);assert.equal(grant.budget.budgetMicroUsd,10_000_000);assert.equal(grant.budget.spentMicroUsd,100_000);
 assert.equal(current.continueOwnerRun({missionId:input.missionId,grantKey:'owner-run-second'}).raised,false);
});

test('a new mission stays on the two-dollar default until the owner authorizes more', () => {
  const store = createDurableObjectMissionCostBudgetStore({ storage: storage(), budgetMicroUsd: 2_000_000 });
  const budget = store.get({ missionId: 'mission-default-two' });
  assert.equal(budget.budgetMicroUsd, 2_000_000);
  assert.equal(budget.authorizedBudgetMicroUsd, null);
  assert.equal(budget.spentMicroUsd, 0);
  assert.equal(budget.remainingMicroUsd, 2_000_000);
});

test('the owner can authorize five dollars on a new mission before any spend', () => {
  const store = createDurableObjectMissionCostBudgetStore({ storage: storage(), budgetMicroUsd: 2_000_000 });
  const authorized = store.authorize({
    missionId: 'mission-five', projectId: 'a'.repeat(32), authorizedMicroUsd: 5_000_000, actor: 'owner'
  });
  assert.equal(authorized.authorized, true);
  assert.equal(authorized.duplicate, false);
  assert.equal(authorized.budget.budgetMicroUsd, 5_000_000);
  assert.equal(authorized.budget.authorizedBudgetMicroUsd, 5_000_000);
  assert.equal(authorized.budget.remainingMicroUsd, 5_000_000);
  assert.equal(authorized.budget.authorization.actor, 'owner');
  assert.equal(authorized.budget.authorization.projectId, 'a'.repeat(32));
  assert.equal(authorized.budget.authorization.amountMicroUsd, 5_000_000);
  assert.equal(typeof authorized.budget.authorization.authorizedAt, 'string');
  const replay = store.authorize({
    missionId: 'mission-five', projectId: 'a'.repeat(32), authorizedMicroUsd: 5_000_000, actor: 'owner'
  });
  assert.equal(replay.authorized, true);
  assert.equal(replay.duplicate, true);
  assert.equal(replay.budget.budgetMicroUsd, 5_000_000);
});

test('authorization above five dollars is rejected and leaves the default ceiling', () => {
  const store = createDurableObjectMissionCostBudgetStore({ storage: storage(), budgetMicroUsd: 2_000_000 });
  const rejected = store.authorize({
    missionId: 'mission-too-high', projectId: 'a'.repeat(32), authorizedMicroUsd: 5_000_001, actor: 'owner'
  });
  assert.equal(rejected.authorized, false);
  assert.equal(rejected.reason, 'MISSION_COST_AUTHORIZE_MAX_EXCEEDED');
  assert.equal(store.get({ missionId: 'mission-too-high' }).budgetMicroUsd, 2_000_000);
});

test('authorization is bound to the project and cannot top up after the first grant', () => {
  const store = createDurableObjectMissionCostBudgetStore({ storage: storage(), budgetMicroUsd: 2_000_000 });
  store.authorize({
    missionId: 'mission-bound', projectId: 'a'.repeat(32), authorizedMicroUsd: 3_000_000, actor: 'owner'
  });
  const otherProject = store.authorize({
    missionId: 'mission-bound', projectId: 'b'.repeat(32), authorizedMicroUsd: 3_000_000, actor: 'owner'
  });
  assert.equal(otherProject.authorized, false);
  assert.equal(otherProject.reason, 'MISSION_COST_AUTHORIZE_PROJECT_MISMATCH');
  const topped = store.authorize({
    missionId: 'mission-bound', projectId: 'a'.repeat(32), authorizedMicroUsd: 5_000_000, actor: 'owner'
  });
  assert.equal(topped.authorized, false);
  assert.equal(topped.reason, 'MISSION_COST_AUTHORIZE_LOCKED');
  assert.equal(store.get({ missionId: 'mission-bound' }).budgetMicroUsd, 3_000_000);
});

test('authorization is refused after spend or reservation and cannot raise a lowered cap', () => {
  const store = createDurableObjectMissionCostBudgetStore({ storage: storage(), budgetMicroUsd: 2_000_000 });
  store.reserve({ missionId: 'mission-spent', reservationId: id(801), amountMicroUsd: 150_000 });
  const afterReserve = store.authorize({
    missionId: 'mission-spent', projectId: 'a'.repeat(32), authorizedMicroUsd: 5_000_000, actor: 'owner'
  });
  assert.equal(afterReserve.authorized, false);
  assert.equal(afterReserve.reason, 'MISSION_COST_AUTHORIZE_AFTER_SPEND');
  store.settle({ missionId: 'mission-spent', reservationId: id(801), actualMicroUsd: 20_000, costSource: 'provider' });
  const afterSpend = store.authorize({
    missionId: 'mission-spent', projectId: 'a'.repeat(32), authorizedMicroUsd: 5_000_000, actor: 'owner'
  });
  assert.equal(afterSpend.authorized, false);
  assert.equal(afterSpend.reason, 'MISSION_COST_AUTHORIZE_AFTER_SPEND');
  assert.equal(store.get({ missionId: 'mission-spent' }).budgetMicroUsd, 2_000_000);

  store.cap({ missionId: 'mission-capped', capMicroUsd: 1_000_000 });
  const raisedCap = store.authorize({
    missionId: 'mission-capped', projectId: 'a'.repeat(32), authorizedMicroUsd: 5_000_000, actor: 'owner'
  });
  assert.equal(raisedCap.authorized, false);
  assert.equal(raisedCap.reason, 'MISSION_COST_AUTHORIZE_CAPPED');
  assert.equal(store.get({ missionId: 'mission-capped' }).budgetMicroUsd, 1_000_000);
});

test('continuation and a later default increase cannot exceed the authorized ceiling or reset spend', () => {
  const db = storage();
  const store = createDurableObjectMissionCostBudgetStore({ storage: db, budgetMicroUsd: 2_000_000 });
  store.authorize({
    missionId: 'mission-auth-continue', projectId: 'a'.repeat(32), authorizedMicroUsd: 5_000_000, actor: 'owner'
  });
  store.reserve({ missionId: 'mission-auth-continue', reservationId: id(802), amountMicroUsd: 150_000 });
  store.settle({ missionId: 'mission-auth-continue', reservationId: id(802), actualMicroUsd: 40_000, costSource: 'provider' });
  const laterDefault = createDurableObjectMissionCostBudgetStore({ storage: db, budgetMicroUsd: 10_000_000 });
  const continued = laterDefault.continueOwnerRun({ missionId: 'mission-auth-continue', grantKey: 'owner-run-auth-1' });
  assert.equal(continued.raised, false);
  assert.equal(continued.budget.budgetMicroUsd, 5_000_000);
  assert.equal(continued.budget.spentMicroUsd, 40_000);
  assert.equal(continued.budget.remainingMicroUsd, 4_960_000);
  laterDefault.cap({ missionId: 'mission-auth-continue', capMicroUsd: 3_000_000 });
  const afterCap = laterDefault.continueOwnerRun({ missionId: 'mission-auth-continue', grantKey: 'owner-run-auth-2' });
  assert.equal(afterCap.raised, false);
  assert.equal(afterCap.budget.budgetMicroUsd, 3_000_000);
  const reopen = laterDefault.authorize({
    missionId: 'mission-auth-continue', projectId: 'a'.repeat(32), authorizedMicroUsd: 5_000_000, actor: 'owner'
  });
  assert.equal(reopen.duplicate, true);
  assert.equal(reopen.budget.budgetMicroUsd, 3_000_000);
  assert.equal(laterDefault.get({ missionId: 'mission-auth-continue' }).budgetMicroUsd, 3_000_000);
});

test('spend remaining and reserved amounts stay distinct after authorization', () => {
  const store = createDurableObjectMissionCostBudgetStore({
    storage: storage(), budgetMicroUsd: 2_000_000, reservationMicroUsd: 150_000
  });
  store.authorize({
    missionId: 'mission-ledger', projectId: 'a'.repeat(32), authorizedMicroUsd: 5_000_000, actor: 'owner'
  });
  store.reserve({ missionId: 'mission-ledger', reservationId: id(803), amountMicroUsd: 150_000 });
  const reserved = store.get({ missionId: 'mission-ledger' });
  assert.equal(reserved.budgetMicroUsd, 5_000_000);
  assert.equal(reserved.spentMicroUsd, 0);
  assert.equal(reserved.reservedMicroUsd, 150_000);
  assert.equal(reserved.remainingMicroUsd, 4_850_000);
  store.settle({ missionId: 'mission-ledger', reservationId: id(803), actualMicroUsd: 25_000, costSource: 'provider' });
  const settled = store.get({ missionId: 'mission-ledger' });
  assert.equal(settled.spentMicroUsd, 25_000);
  assert.equal(settled.reservedMicroUsd, 0);
  assert.equal(settled.remainingMicroUsd, 4_975_000);
  assert.equal(settled.uncertainSpentMicroUsd, 0);
});
