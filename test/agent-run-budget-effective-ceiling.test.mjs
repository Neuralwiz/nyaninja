import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentRunBudget } from '../src/core/agent-run-budget.mjs';

for (const [maxRunCostUsd, remainingUsd, expected] of [[1,5,1],[5,1,1],[0,1,1],[1,0,0],[1,undefined,1],[0,undefined,null]]) {
  test('effective ceiling '+JSON.stringify([maxRunCostUsd,remainingUsd]), () => {
    const budget = createAgentRunBudget({policy:{maxRunMs:10000,maxRunCostUsd,remainingUsd},now:()=>0});
    assert.equal(budget.remainingUsd(),expected);
    if(expected===null) { assert.equal(budget.exhaustedReason(),null); return; }
    budget.restore({runCostUsd:expected,remainingActiveMs:10000});
    assert.equal(budget.remainingUsd(),0);
    assert.equal(budget.exhaustedReason(),'COST_CEILING_EXCEEDED');
  });
}

test('live mission balance already accounts for checkpoint spend, including after time reset', () => {
  const budget = createAgentRunBudget({policy:{maxRunMs:10000,maxRunCostUsd:5,remainingUsd:2,remainingUsdIsLiveMissionBalance:true}});
  budget.restore({runCostUsd:3,integrity:'verified'});
  assert.equal(budget.remainingUsd(),2);
  assert.equal(budget.exhaustedReason(),null);
  budget.addCost(0.5);
  budget.restore({runCostUsd:budget.costUsd(),integrity:'verified'});
  assert.equal(budget.remainingUsd(),1.5);
  budget.addCost(1.5);
  assert.equal(budget.costUsd(),5);
  assert.equal(budget.exhaustedReason(),'COST_CEILING_EXCEEDED');
});

test('fresh credit remains subordinate to the cumulative run cap and zero balance', () => {
  for (const [cap, credit, expected] of [[4,2,1],[0,2,2],[5,0,0],[3,2,0]]) {
    const budget = createAgentRunBudget({policy:{maxRunMs:10000,maxRunCostUsd:cap,remainingUsd:credit,remainingUsdIsLiveMissionBalance:true}});
    budget.restore({runCostUsd:3,integrity:'verified'});
    assert.equal(budget.remainingUsd(),expected);
    assert.equal(budget.exhaustedReason(),expected === 0 ? 'COST_CEILING_EXCEEDED' : null);
  }
});
