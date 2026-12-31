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
