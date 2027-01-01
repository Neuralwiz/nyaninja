import test from 'node:test';
import assert from 'node:assert/strict';
import { compileResearchMemory, verifyResearchMemory } from '../src/reality/research-memory.mjs';
import { independentlyVerifyResearchResult } from '../src/reality/research-result-verifier.mjs';
import { planAutonomousResearch } from '../src/reality/autonomous-research-loop.mjs';

const planInput = {
  question: 'Does the revised thermal controller preserve margin during a dust event?',
  hypotheses: [
    { id: 'baseline', claim: 'Baseline controller preserves margin.', rationale: 'Reference case.', predictions: ['Margin remains above threshold.'], falsifiers: ['Margin falls below threshold.'], evidenceRefs: ['measured-data'] },
    { id: 'revised', claim: 'Revised controller improves margin.', rationale: 'New control policy.', predictions: ['Margin improves.'], falsifiers: ['No improvement under matched conditions.'], evidenceRefs: ['published-data'] }
  ],
  experiments: [{ id: 'thermal-test', question: 'Measure thermal margin.', discriminates: ['baseline','revised'], method: 'Run a bounded matched offline test.', requiredEvidence: ['thermal_margin'], acceptanceCriteria: [{ metric: 'thermal_margin', operator: 'gte', threshold: 5, unit: 'C' }], falsification: 'Margin below threshold.', costUnits: 1, executionClass: 'offline' }],
  evidence: [
    { id: 'measured-data', kind: 'measurement', description: 'Measured trace', status: 'measured', sourceRef: 'dataset:17' },
    { id: 'published-data', kind: 'paper', description: 'Published estimate', status: 'published', sourceRef: 'paper:2' }
  ],
  budget: { maxExperiments: 1, maxCostUnits: 2 }
};

test('Research Memory retains verified outcomes and turns inconclusive checks into explicit next-cycle gaps', () => {
  const plan = planAutonomousResearch(planInput);
  const receipt = independentlyVerifyResearchResult({ plan, experimentId: 'thermal-test',
    observations: [{ metric: 'other_metric', value: 4, unit: 'C', evidenceRef: 'measured-data' }], evaluatorId: 'independent-checker' });
  assert.equal(receipt.verdict, 'inconclusive');
  const memory = compileResearchMemory({ question: plan.question,
    cycles: [{ cycleId: 'cycle-001', planSha256: plan.receiptSha256, verificationReceipts: [receipt] }],
    candidates: [{ id: 'add-sensor', question: 'Collect the missing thermal margin measurement?', method: 'Add an independently sourced sensor observation with the exact declared metric and unit.', targetsGapIds: ['gap_thermal-test_thermal_margin'], discriminates: ['baseline','revised'], costUnits: 1, executionClass: 'offline' }],
    budget: { maxCostUnits: 2, maxExperiments: 2 } });
  assert.equal(memory.history.counts.inconclusive, 1);
  assert.equal(memory.knowledgeGaps[0].id, 'gap_thermal-test_thermal_margin');
  assert.deepEqual(memory.nextIteration.selected, ['add-sensor']);
  assert.match(memory.nextIteration.ranked[0].selectionReason, /unresolved_knowledge_gaps/);
  assert.equal(verifyResearchMemory(memory), true);
  assert.equal(verifyResearchMemory({ ...memory, history: { cycles: [] } }), false);
});

test('Research Memory rejects unverified or cross-plan receipts', () => {
  const plan = planAutonomousResearch(planInput);
  assert.throws(() => compileResearchMemory({ question: plan.question,
    cycles: [{ cycleId: 'cycle-001', planSha256: plan.receiptSha256, verificationReceipts: [{ verdict: 'criteria_satisfied' }] }],
    budget: { maxCostUnits: 1, maxExperiments: 1 } }), /RESEARCH_MEMORY_RECEIPT_INVALID/);
});

test('falsified outcomes create mechanism-discovery gaps rather than being discarded', () => {
  const plan = planAutonomousResearch(planInput);
  const receipt = independentlyVerifyResearchResult({ plan, experimentId: 'thermal-test',
    observations: [{ metric: 'thermal_margin', value: 2, unit: 'C', evidenceRef: 'measured-data' }], evaluatorId: 'independent-checker' });
  const memory = compileResearchMemory({ question: plan.question,
    cycles: [{ cycleId: 'cycle-002', planSha256: plan.receiptSha256, verificationReceipts: [receipt] }],
    budget: { maxCostUnits: 0, maxExperiments: 1 } });
  assert.equal(memory.history.counts.falsified, 1);
  assert.equal(memory.knowledgeGaps[0].id, 'gap_thermal-test_thermal_margin_counterexample');
  assert.equal(memory.nextIteration.selected.length, 0);
  assert.equal(memory.nextIteration.designBrief.reason, 'No affordable, non-repeated candidate currently covers an unresolved gap.');
});

test('successful verification closes explicitly linked gaps and memory blocks repeated experiment IDs', () => {
  const plan = planAutonomousResearch(planInput);
  const inconclusive = independentlyVerifyResearchResult({ plan, experimentId: 'thermal-test',
    observations: [{ metric: 'other_metric', value: 4, unit: 'C', evidenceRef: 'measured-data' }], evaluatorId: 'independent-checker' });
  const successful = independentlyVerifyResearchResult({ plan, experimentId: 'thermal-test',
    observations: [{ metric: 'thermal_margin', value: 7, unit: 'C', evidenceRef: 'measured-data' }], evaluatorId: 'independent-checker' });
  const memory = compileResearchMemory({ question: plan.question,
    cycles: [
      { cycleId: 'cycle-001', planSha256: plan.receiptSha256, verificationReceipts: [inconclusive] },
      { cycleId: 'cycle-002', planSha256: plan.receiptSha256, verificationReceipts: [successful] }
    ],
    knowledgeGaps: [{ id: 'thermal-margin-gap', question: 'Is the required thermal margin present?',
      reason: 'The prior experiment lacked the thermal margin observation.',
      requiredEvidence: ['thermal_margin observation'], resolvesOnMetrics: ['thermal_margin'], priority: 5 }],
    candidates: [{ id: 'thermal-test', question: 'Repeat the same thermal test.',
      method: 'Repeat the prior measurement without changing its design.',
      targetsGapIds: ['thermal-margin-gap'], discriminates: ['baseline','revised'],
      costUnits: 1, executionClass: 'offline' }],
    budget: { maxCostUnits: 2, maxExperiments: 1 } });
  assert.equal(memory.history.counts.criteriaSatisfied, 1);
  assert.equal(memory.resolvedKnowledgeGaps.length, 2);
  assert.deepEqual(memory.knowledgeGaps, []);
  assert.equal(memory.nextIteration.selected.length, 0);
  assert.equal(memory.nextIteration.ranked[0].admission, 'blocked_repeat');
  assert.equal(memory.nextIteration.ranked[0].selectionReason, 'already_executed_in_prior_cycles');
});

test('Research Memory allows an explicitly justified replication of a prior experiment', () => {
  const plan = planAutonomousResearch(planInput);
  const inconclusive = independentlyVerifyResearchResult({ plan, experimentId: 'thermal-test',
    observations: [{ metric: 'other_metric', value: 4, unit: 'C', evidenceRef: 'measured-data' }], evaluatorId: 'independent-checker' });
  const memory = compileResearchMemory({ question: plan.question,
    cycles: [{ cycleId: 'cycle-001', planSha256: plan.receiptSha256, verificationReceipts: [inconclusive] }],
    candidates: [{ id: 'thermal-test', question: 'Repeat thermal measurement with improved sensor coverage.',
      method: 'Repeat the same criterion with an independently instrumented sensor channel.',
      targetsGapIds: ['gap_thermal-test_thermal_margin'], discriminates: ['baseline','revised'],
      costUnits: 1, executionClass: 'offline',
      replicationRationale: 'The prior run was inconclusive because the required metric was not observed; this replication adds the missing sensor channel.' }],
    budget: { maxCostUnits: 2, maxExperiments: 1 } });
  assert.deepEqual(memory.nextIteration.selected, ['thermal-test']);
  assert.equal(memory.nextIteration.ranked[0].previouslyExecuted, false);
  assert.equal(memory.nextIteration.ranked[0].admission, 'proposed');
});

test('research memory rejects replay across different cycle IDs', () => {
  const plan = planAutonomousResearch(planInput);
  const receipt = independentlyVerifyResearchResult({ plan, experimentId: 'thermal-test',
    observations: [{ metric: 'thermal_margin', value: 7, unit: 'C', evidenceRef: 'measured-data' }],
    evaluatorId: 'independent-checker' });
  assert.throws(() => compileResearchMemory({ question: plan.question,
    cycles: ['cycle-001','cycle-002'].map(cycleId => ({ cycleId, planSha256: plan.receiptSha256,
      verificationReceipts: [JSON.parse(JSON.stringify(receipt))] })),
    budget: { maxCostUnits: 2, maxExperiments: 2 } }), /RESEARCH_MEMORY_RECEIPT_DUPLICATE/);
});

test('research memory enforces cumulative cost and skips unaffordable candidates', () => {
  const input = { question: planInput.question, cycles: [],
    knowledgeGaps: [{ id: 'margin-gap', question: 'What is the margin?', reason: 'Missing measurement.',
      requiredEvidence: ['thermal_margin'], priority: 5 }],
    candidates: [['test-a',6],['test-b',6],['test-c',4]].map(([id,costUnits]) => ({
      id, costUnits, question: 'Measure margin.', method: 'Run offline measurement.',
      targetsGapIds: ['margin-gap'], discriminates: ['baseline','revised'], executionClass: 'offline' })),
    budget: { maxCostUnits: 10, maxExperiments: 3 } };
  const memory = compileResearchMemory(input);
  assert.deepEqual(memory.nextIteration.selected, ['test-c','test-a']);
  assert.equal(memory.nextIteration.ranked.filter(row => memory.nextIteration.selected.includes(row.id))
    .reduce((sum,row) => sum + row.costUnits,0), 10);
  assert.deepEqual(compileResearchMemory({ ...input, budget: { maxCostUnits: 0, maxExperiments: 3 } }).nextIteration.selected, []);
});
