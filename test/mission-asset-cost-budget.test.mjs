import test from 'node:test';
import assert from 'node:assert/strict';
import { createMissionAssetCostBudget } from '../src/core/mission-asset-cost-budget.mjs';

function harness({ missionReserved = true, projectReserved = true, projectThrows = null } = {}) {
  const calls = [];
  const missionBudget = {
    async reserve(input) {
      calls.push(['mission.reserve', input]);
      return { reserved: missionReserved };
    },
    async settle(input) {
      calls.push(['mission.settle', input]);
      return { settled: true, duplicate: false };
    }
  };
  const projectBudget = {
    async reserve(input) {
      calls.push(['project.reserve', input]);
      if (projectThrows) throw projectThrows;
      return { reserved: projectReserved, reason: projectReserved ? null : 'GAME_ASSET_BUDGET_EXHAUSTED' };
    },
    async settle(input) {
      calls.push(['project.settle', input]);
      return { settled: true, duplicate: false, budget: { remainingUsd: 4.92 } };
    }
  };
  return { budget: createMissionAssetCostBudget({ missionBudget, projectBudget }), calls };
}

test('duplicate Mission image reservations never open a project reservation', async () => {
  const calls = [];
  const budget = createMissionAssetCostBudget({
    missionBudget: {
      async reserve(input) { calls.push(['mission.reserve', input]); return { reserved: true, duplicate: true }; },
      async settle(input) { calls.push(['mission.settle', input]); return { settled: true }; }
    },
    projectBudget: {
      async reserve(input) { calls.push(['project.reserve', input]); return { reserved: true }; },
      async settle() { throw new Error('must not settle project'); }
    }
  });
  await assert.rejects(budget.reserve({ amountUsd: 0.08 }), error => error.message === 'MISSION_COST_CEILING_EXCEEDED');
  assert.deepEqual(calls.map(([name]) => name), ['mission.reserve']);
});

test('Mission ceiling refusal prevents any project reservation or provider work', async () => {
  const { budget, calls } = harness({ missionReserved: false });
  await assert.rejects(budget.reserve({ amountUsd: 0.08 }), error => error.message === 'MISSION_COST_CEILING_EXCEEDED');
  assert.deepEqual(calls.map(([name]) => name), ['mission.reserve']);
});

test('project asset cap refusal compensates the Mission reservation before returning', async () => {
  const { budget, calls } = harness({ projectReserved: false });
  await assert.rejects(budget.reserve({ amountUsd: 0.08 }), error => error.message === 'GAME_ASSET_BUDGET_EXHAUSTED');
  assert.deepEqual(calls.map(([name]) => name), ['mission.reserve', 'project.reserve', 'mission.settle']);
  assert.deepEqual(calls[2][1], {
    reservationId: calls[0][1].reservationId, actualMicroUsd: 0, costSource: 'estimate', outcome: 'failed'
  });
});

test('project budget adapter errors also release the Mission reservation', async () => {
  const { budget, calls } = harness({ projectThrows: new Error('PROJECT_STORE_UNAVAILABLE') });
  await assert.rejects(budget.reserve({ amountUsd: 0.09 }), error => error.message === 'PROJECT_STORE_UNAVAILABLE');
  assert.deepEqual(calls.map(([name]) => name), ['mission.reserve', 'project.reserve', 'mission.settle']);
});

test('successful image settlement reconciles one provider cost to both budget scopes', async () => {
  const { budget, calls } = harness();
  const reservation = await budget.reserve({ amountUsd: 0.09 });
  const result = await budget.settle({ reservation, usage: { costUsd: 0.05, costSource: 'provider' }, outcome: 'completed' });
  assert.equal(result.actualCostUsd, 0.05);
  assert.equal(result.actualMicroUsd, 50_000);
  assert.equal(result.missionCostSource, 'provider');
  assert.equal(result.projectCostSource, 'provider');
  assert.equal(reservation.settled, true);
  assert.deepEqual(calls.map(([name]) => name), ['mission.reserve', 'project.reserve', 'mission.settle', 'project.settle']);
  assert.equal(calls[2][1].actualMicroUsd, 50_000);
  assert.equal(calls[3][1].actualCostUsd, 0.05);
});

test('ambiguous image outcome is charged at the full reservation in both ledgers', async () => {
  const { budget, calls } = harness();
  const reservation = await budget.reserve({ amountUsd: 0.08 });
  const result = await budget.settle({ reservation, usage: null, outcome: 'failed' });
  assert.equal(result.actualCostUsd, 0.08);
  assert.equal(result.actualMicroUsd, 80_000);
  assert.equal(result.missionCostSource, 'conservative_estimate');
  assert.equal(result.projectCostSource, 'conservative_estimate');
  assert.equal(calls[2][1].actualMicroUsd, 80_000);
  assert.equal(calls[3][1].actualCostUsd, 0.08);
});

test('repeated settlement is a no-op after both durable ledgers are settled', async () => {
  const { budget, calls } = harness();
  const reservation = await budget.reserve({ amountUsd: 0.08 });
  await budget.settle({ reservation, usage: { costUsd: 0.04, costSource: 'provider' } });
  assert.equal(await budget.settle({ reservation, usage: { costUsd: 0.04, costSource: 'provider' } }), null);
  assert.equal(calls.filter(([name]) => name === 'mission.settle').length, 1);
  assert.equal(calls.filter(([name]) => name === 'project.settle').length, 1);
});

test('invalid reservation amounts are rejected before either budget is touched', async () => {
  const { budget, calls } = harness();
  await assert.rejects(budget.reserve({ amountUsd: 0 }), error => error.message === 'MISSION_ASSET_COST_RESERVATION_INVALID');
  assert.equal(calls.length, 0);
});
