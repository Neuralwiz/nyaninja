import test from 'node:test';
import assert from 'node:assert/strict';
import { createDurableObjectMissionWorkBudgetStore } from '../src/core/durable-object-mission-work-budget-store.mjs';
import { estimateResearchExperimentWork } from '../src/core/research-experiment-work-estimator.mjs';

function storage() {
  const rows = new Map();
  return {
    rows,
    transactionSync(callback) { return callback(); },
    kv: {
      get(key) { return rows.has(key) ? structuredClone(rows.get(key)) : undefined; },
      put(key, value) { rows.set(key, structuredClone(value)); }
    }
  };
}
const id = value => `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const fence = (overrides = {}) => ({
  projectId: 'project-a', missionId: 'mission-a', runId: 'run-a',
  attemptId: 'attempt-a', generation: 1, planDigest: 'a'.repeat(64), ...overrides
});
const estimate = (steps = 12) => estimateResearchExperimentWork({
  adapterId: 'game_world_experiment',
  input: {
    maxTicks: steps, candidates: [{}],
    scenarios: [{ actions: [{}, {}] }],
    discoverySeeds: [1, 2, 3], holdoutSeeds: [4, 5]
  }
});

test('reserves verified work against one project Mission and is idempotent', () => {
  const db = storage();
  const first = createDurableObjectMissionWorkBudgetStore({ storage: db, budgetWorkUnits: 100_000 });
  const second = createDurableObjectMissionWorkBudgetStore({ storage: db, budgetWorkUnits: 100_000 });
  const proposal = estimate();
  const reserved = first.reserve({ fence: fence(), reservationId: id(1), estimate: proposal });
  assert.equal(reserved.reserved, true);
  assert.equal(reserved.budget.reservedWorkUnits, proposal.workUnits);
  assert.equal(second.reserve({ fence: fence(), reservationId: id(1), estimate: proposal }).duplicate, true);
  assert.equal(second.get({ projectId: 'project-a', missionId: 'mission-b' }).reservedWorkUnits, 0);
});

test('separates same Mission IDs across projects', () => {
  const store = createDurableObjectMissionWorkBudgetStore({ storage: storage(), budgetWorkUnits: 100_000 });
  const proposal = estimate();
  store.reserve({ fence: fence(), reservationId: id(2), estimate: proposal });
  assert.equal(store.get({ projectId: 'project-b', missionId: 'mission-a' }).reservedWorkUnits, 0);
});

test('rejects a reservation whose estimate, plan or run fence was changed', () => {
  const store = createDurableObjectMissionWorkBudgetStore({ storage: storage(), budgetWorkUnits: 100_000 });
  const proposal = estimate();
  store.reserve({ fence: fence(), reservationId: id(3), estimate: proposal });
  assert.throws(() => store.reserve({
    fence: fence({ planDigest: 'b'.repeat(64) }), reservationId: id(3), estimate: proposal
  }), /MISSION_WORK_RESERVATION_CONFLICT/);
  assert.throws(() => store.settle({
    fence: fence({ runId: 'run-other' }), reservationId: id(3), actualWorkUnits: proposal.workUnits
  }), /MISSION_WORK_RESERVATION_FENCE_MISMATCH/);
});

test('rejects tampered or unsupported work estimates before reservation', () => {
  const store = createDurableObjectMissionWorkBudgetStore({ storage: storage(), budgetWorkUnits: 100_000 });
  const proposal = estimate();
  assert.throws(() => store.reserve({
    fence: fence(), reservationId: id(4), estimate: { ...proposal, workUnits: proposal.workUnits + 1 }
  }), /MISSION_WORK_ESTIMATE_INVALID/);
  assert.throws(() => store.reserve({
    fence: fence(), reservationId: id(5), estimate: { ...proposal, adapterId: 'model_selected_adapter' }
  }), /MISSION_WORK_ESTIMATE_INVALID/);
});

test('rejects reservations above the Mission compute-work ceiling', () => {
  const store = createDurableObjectMissionWorkBudgetStore({ storage: storage(), budgetWorkUnits: 100 });
  const proposal = estimate();
  assert.equal(store.reserve({ fence: fence(), reservationId: id(6), estimate: proposal }).reason,
    'MISSION_WORK_CEILING_EXCEEDED');
  assert.equal(store.get({ projectId: 'project-a', missionId: 'mission-a' }).reservedWorkUnits, 0);
});

test('caps retained reservation records instead of allowing unbounded Mission growth', () => {
  const store = createDurableObjectMissionWorkBudgetStore({
    storage: storage(), budgetWorkUnits: 100_000, maxReservations: 1
  });
  const proposal = estimate();
  assert.equal(store.reserve({ fence: fence(), reservationId: id(20), estimate: proposal }).reserved, true);
  assert.equal(store.reserve({
    fence: fence({ runId: 'run-b', attemptId: 'attempt-b' }), reservationId: id(21), estimate: proposal
  }).reason, 'MISSION_WORK_RESERVATION_CAP_REACHED');
});

test('settles actual work once and detects settlement conflicts', () => {
  const store = createDurableObjectMissionWorkBudgetStore({ storage: storage(), budgetWorkUnits: 100_000 });
  const proposal = estimate();
  store.reserve({ fence: fence(), reservationId: id(7), estimate: proposal });
  const settled = store.settle({
    fence: fence(), reservationId: id(7), actualWorkUnits: proposal.workUnits - 1, outcome: 'completed'
  });
  assert.equal(settled.settled, true);
  assert.equal(settled.budget.spentWorkUnits, proposal.workUnits - 1);
  assert.equal(settled.budget.reservedWorkUnits, 0);
  assert.equal(store.settle({
    fence: fence(), reservationId: id(7), actualWorkUnits: proposal.workUnits - 1, outcome: 'completed'
  }).duplicate, true);
  assert.throws(() => store.settle({
    fence: fence(), reservationId: id(7), actualWorkUnits: 0, outcome: 'failed'
  }), /MISSION_WORK_SETTLEMENT_CONFLICT/);
});

test('charges unknown outcomes at least the reserved amount', () => {
  const store = createDurableObjectMissionWorkBudgetStore({ storage: storage(), budgetWorkUnits: 100_000 });
  const proposal = estimate();
  store.reserve({ fence: fence(), reservationId: id(8), estimate: proposal });
  const result = store.settle({ fence: fence(), reservationId: id(8), outcome: 'unknown' });
  assert.equal(result.budget.spentWorkUnits, proposal.workUnits);
  assert.equal(result.budget.reservedWorkUnits, 0);
});

test('charges overruns rather than hiding work beyond the reservation', () => {
  const store = createDurableObjectMissionWorkBudgetStore({ storage: storage(), budgetWorkUnits: 100_000 });
  const proposal = estimate();
  store.reserve({ fence: fence(), reservationId: id(9), estimate: proposal });
  const result = store.settle({
    fence: fence(), reservationId: id(9), actualWorkUnits: proposal.workUnits + 5, outcome: 'completed'
  });
  assert.equal(result.overrun, true);
  assert.equal(result.budget.spentWorkUnits, proposal.workUnits + 5);
});

test('expired reservations become conservative unknown spend and cannot be refunded', () => {
  let now = 1_000;
  const store = createDurableObjectMissionWorkBudgetStore({
    storage: storage(), budgetWorkUnits: 100_000, reservationTtlMs: 30_000, now: () => now
  });
  const proposal = estimate();
  store.reserve({ fence: fence(), reservationId: id(10), estimate: proposal });
  now += 30_001;
  const budget = store.get({ projectId: 'project-a', missionId: 'mission-a' });
  assert.equal(budget.spentWorkUnits, proposal.workUnits);
  assert.equal(budget.reservedWorkUnits, 0);
  assert.throws(() => store.settle({
    fence: fence(), reservationId: id(10), actualWorkUnits: 0, outcome: 'completed'
  }), /MISSION_WORK_SETTLEMENT_CONFLICT/);
});

test('validates ledger configuration and refuses inconsistent stored counters', () => {
  assert.throws(() => createDurableObjectMissionWorkBudgetStore({
    storage: storage(), budgetWorkUnits: 0
  }), /MISSION_WORK_BUDGET_CONFIG_INVALID/);
  const db = storage();
  const store = createDurableObjectMissionWorkBudgetStore({ storage: db, budgetWorkUnits: 100_000 });
  const proposal = estimate();
  store.reserve({ fence: fence(), reservationId: id(11), estimate: proposal });
  const [key, record] = [...db.rows.entries()][0];
  db.rows.set(key, { ...record, reservedWorkUnits: 0 });
  assert.throws(() => store.get({ projectId: 'project-a', missionId: 'mission-a' }),
    /MISSION_WORK_BUDGET_RECORD_INVALID/);
});

test('configuration changes preserve existing mission ceilings and allow settlement',()=>{
 const db=storage();const original=createDurableObjectMissionWorkBudgetStore({storage:db,budgetWorkUnits:100_000});
 const proposal=estimate();const input={fence:fence(),reservationId:id(501)};
 assert.equal(original.reserve({...input,estimate:proposal}).reserved,true);
 const updated=createDurableObjectMissionWorkBudgetStore({storage:db,budgetWorkUnits:500_000});
 const result=updated.settle({...input,actualWorkUnits:proposal.workUnits});
 assert.equal(result.settled,true);assert.equal(result.budget.budgetWorkUnits,100_000);assert.equal(result.budget.spentWorkUnits,proposal.workUnits);
 assert.equal(updated.get({projectId:'project-a',missionId:'mission-new'}).budgetWorkUnits,500_000);
});
