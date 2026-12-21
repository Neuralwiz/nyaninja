import test from 'node:test';
import assert from 'node:assert/strict';
import { RunJournal, boundedPayload } from '../src/core/journal.mjs';
import { planAutonomousResearch, verifyAutonomousResearchPlan } from '../src/reality/autonomous-research-loop.mjs';
import { independentlyVerifyResearchResult } from '../src/reality/research-result-verifier.mjs';
import { compileResearchMemory } from '../src/reality/research-memory.mjs';
import {
  compactResearchPlanReceipt,
  compactResearchVerificationReceipt,
  survivesJournalBounds
} from '../src/reality/research-journal-capsule.mjs';
import {
  hydrateResearchMemoryFromJournal,
  verifyResearchJournalHydration
} from '../src/reality/research-journal-hydration.mjs';
import { createResearchMemoryTool } from '../src/core/mission-research-memory-tool.mjs';
import { createAutonomousResearchTool } from '../src/core/mission-autonomous-research-tools.mjs';
import { createResearchResultVerifierTool } from '../src/core/mission-research-verifier-tool.mjs';

const planInput = {
  question: 'Does journal-backed research memory recover prior verified outcomes without model reconstruction?',
  hypotheses: [
    { id: 'manual', claim: 'The model must reconstruct prior receipts.', rationale: 'Current tool contract.', predictions: ['Empty cycles lose history.'], falsifiers: ['History is recovered automatically.'], evidenceRefs: ['obs-1'] },
    { id: 'hydrated', claim: 'Journal hydration recovers verified receipts.', rationale: 'Append-only journal already stores tool receipts.', predictions: ['Hydrated cycles match verified receipts.'], falsifiers: ['Hydration invents or drops verified outcomes.'], evidenceRefs: ['obs-1'] }
  ],
  experiments: [{ id: 'memory-recover', question: 'Can verified receipts be recovered from the journal?', discriminates: ['manual', 'hydrated'], method: 'Replay journal receipts into research memory.', requiredEvidence: ['recovered_verified_outcomes'], acceptanceCriteria: [{ metric: 'recovered_verified_outcomes', operator: 'gte', threshold: 1, unit: 'count' }], falsification: 'Zero verified outcomes recovered.', costUnits: 1, executionClass: 'offline' }],
  evidence: [{ id: 'obs-1', kind: 'measurement', description: 'Journal replay observation', status: 'measured', sourceRef: 'journal:local' }],
  budget: { maxExperiments: 1, maxCostUnits: 2 }
};

test('full research plans do not survive journal bounds, while compact capsules do', async () => {
  const plan = planAutonomousResearch(planInput);
  assert.equal(verifyAutonomousResearchPlan(plan), true);
  assert.equal(verifyAutonomousResearchPlan(boundedPayload(plan)), false);
  const capsule = compactResearchPlanReceipt(plan);
  assert.equal(survivesJournalBounds(capsule), true);
  const receipt = independentlyVerifyResearchResult({
    plan, experimentId: 'memory-recover',
    observations: [{ metric: 'recovered_verified_outcomes', value: 0, unit: 'count', evidenceRef: 'obs-1' }],
    evaluatorId: 'independent-checker'
  });
  assert.equal(survivesJournalBounds(compactResearchVerificationReceipt(receipt)), true);
});

test('empty caller-supplied cycles lose verified journal history', () => {
  const plan = planAutonomousResearch(planInput);
  const receipt = independentlyVerifyResearchResult({
    plan, experimentId: 'memory-recover',
    observations: [{ metric: 'recovered_verified_outcomes', value: 0, unit: 'count', evidenceRef: 'obs-1' }],
    evaluatorId: 'independent-checker'
  });
  const memory = compileResearchMemory({
    question: plan.question, cycles: [], budget: { maxCostUnits: 2, maxExperiments: 1 }
  });
  assert.equal(receipt.verdict, 'falsified');
  assert.equal(memory.history.counts.falsified, 0);
});

test('journal hydration recovers verified falsifications and ignores truncated plans', async () => {
  const journal = new RunJournal({ runId: 'hydrate-1', missionId: 'mission-hydrate', projectId: 'project-hydrate' });
  const planTool = createAutonomousResearchTool({ emit() {} });
  const verifyTool = createResearchResultVerifierTool({ emit() {} });
  const plan = await planTool.execute(planInput);
  await journal.append({
    kind: 'tool', name: 'mission_autonomous_research_plan', status: 'ok',
    input: planInput, output: planTool.toReceiptOutput({ output: plan })
  });
  const receipt = await verifyTool.execute({
    plan, experimentId: 'memory-recover',
    observations: [{ metric: 'recovered_verified_outcomes', value: 0, unit: 'count', evidenceRef: 'obs-1' }],
    evaluatorId: 'independent-checker'
  });
  await journal.append({
    kind: 'tool', name: 'mission_research_independent_verify', status: 'ok',
    input: { experimentId: 'memory-recover' }, output: verifyTool.toReceiptOutput({ output: receipt })
  });
  const hydration = await hydrateResearchMemoryFromJournal({
    journal, question: plan.question, budget: { maxCostUnits: 2, maxExperiments: 1 }
  });
  assert.equal(verifyResearchJournalHydration(hydration), true);
  assert.equal(hydration.recoveredVerifiedOutcomes, 1);
  assert.equal(hydration.memory.history.counts.falsified, 1);
  assert.equal(hydration.truncatedPlanCount, 0);

  const legacy = new RunJournal({ runId: 'hydrate-legacy' });
  await legacy.append({ kind: 'tool', name: 'mission_autonomous_research_plan', status: 'ok', input: planInput, output: plan });
  await legacy.append({ kind: 'tool', name: 'mission_research_independent_verify', status: 'ok', input: {}, output: receipt });
  const recovered = await hydrateResearchMemoryFromJournal({
    journal: legacy, question: plan.question, budget: { maxCostUnits: 2, maxExperiments: 1 }
  });
  assert.equal(recovered.truncatedPlanCount, 1);
  assert.equal(recovered.memory.history.counts.falsified, 1);
});

test('research memory tool hydrates omitted cycles from the journal', async () => {
  const journal = new RunJournal({ runId: 'hydrate-tool' });
  const plan = planAutonomousResearch(planInput);
  const receipt = independentlyVerifyResearchResult({
    plan, experimentId: 'memory-recover',
    observations: [{ metric: 'recovered_verified_outcomes', value: 0, unit: 'count', evidenceRef: 'obs-1' }],
    evaluatorId: 'independent-checker'
  });
  await journal.append({
    kind: 'tool', name: 'mission_research_independent_verify', status: 'ok',
    input: {}, output: compactResearchVerificationReceipt(receipt)
  });
  const tool = createResearchMemoryTool({ emit() {}, getJournal: () => journal });
  const memory = await tool.execute({ question: plan.question, budget: { maxCostUnits: 2, maxExperiments: 1 } });
  assert.equal(memory.history.counts.falsified, 1);
  assert.equal(tool.toReceiptOutput({ output: memory }).memorySha256, memory.memorySha256);
});

test('hydration rejects a corrupt journal and unverified receipts', async () => {
  const journal = new RunJournal({ runId: 'hydrate-bad' });
  await journal.append({
    kind: 'tool', name: 'mission_research_independent_verify', status: 'ok',
    input: {}, output: { verdict: 'criteria_satisfied' }
  });
  const hydration = await hydrateResearchMemoryFromJournal({
    journal, question: planInput.question, budget: { maxCostUnits: 1, maxExperiments: 1 }
  });
  assert.equal(hydration.recoveredVerifiedOutcomes, 0);
  assert.equal(hydration.dropped[0].reason, 'verification_unrecoverable');
});
