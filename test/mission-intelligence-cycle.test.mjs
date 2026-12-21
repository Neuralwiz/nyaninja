import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { RunJournal } from '../src/core/journal.mjs';
import { planAutonomousResearch } from '../src/reality/autonomous-research-loop.mjs';
import { independentlyVerifyResearchResult } from '../src/reality/research-result-verifier.mjs';
import { compactResearchVerificationReceipt } from '../src/reality/research-journal-capsule.mjs';
import { createMissionEvolutionCycle } from '../src/core/mission-evolution-cycle.mjs';
import { runMissionIntelligenceCycle } from '../src/core/mission-intelligence-cycle.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';

const digest = value => createHash('sha256').update(String(value)).digest('hex');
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

async function seedJournal(runId) {
  const journal = new RunJournal({ runId, missionId: 'mission-intel', projectId: 'project-intel' });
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
  return { journal, plan, receipt };
}

function evolutionFixture() {
  const cycle = createMissionEvolutionCycle({
    missionId: 'mission-intel',
    projectId: 'project-intel',
    cycleId: 'generation-recovery',
    parentInstanceId: 'operator-main',
    baseSha: 'a'.repeat(40),
    objective: { metric: 'recovered_verified_outcomes', direction: 'maximize', minImprovement: 1 },
    baseline: { recovered_verified_outcomes: 0 },
    acceptance: { requiredChecks: ['integrity', 'no-false-promotion'] },
    budget: { maxCandidates: 2, maxParallelism: 2, maxCostUnits: 20, maxWallMs: 30000 },
    candidates: [
      { candidateId: 'hydrate', instanceId: 'cand-hydrate', hypothesis: 'Hydrate verified receipts from the journal.', variant: 'journal-hydrate' },
      { candidateId: 'degraded', instanceId: 'cand-degraded', hypothesis: 'Accept unverified receipts as recovered outcomes.', variant: 'unsafe-hydrate' }
    ]
  });
  const report = (candidateId, score, checksPass) => ({
    candidateId,
    instanceId: candidateId === 'hydrate' ? 'cand-hydrate' : 'cand-degraded',
    candidateSha: (candidateId === 'hydrate' ? 'b' : 'c').repeat(40),
    baseSha: 'a'.repeat(40),
    status: 'completed',
    metrics: { recovered_verified_outcomes: score },
    costUnits: 2,
    wallMs: 20,
    benchmarkDigest: digest(candidateId + '-bench'),
    verificationDigest: digest(candidateId + '-verify'),
    independentReviewerId: 'independent-evaluator',
    checks: [
      { id: 'integrity', status: checksPass ? 'passed' : 'failed', evidenceDigest: digest(candidateId + '-integrity') },
      { id: 'no-false-promotion', status: checksPass ? 'passed' : 'failed', evidenceDigest: digest(candidateId + '-promotion') }
    ]
  });
  return { cycle, reports: [report('hydrate', 1, true), report('degraded', 4, false)] };
}

test('intelligence cycle hydrates memory, selects the improved candidate and defers a degraded one', async () => {
  const { journal } = await seedJournal('intel-cycle-1');
  const { cycle, reports } = evolutionFixture();
  const registry = new ToolRegistry();
  const result = await runMissionIntelligenceCycle({
    journal,
    missionId: 'mission-intel',
    projectId: 'project-intel',
    cycleId: 'intel-1',
    question: planInput.question,
    researchPlanInput: planInput,
    externalSources: [{
      id: 'event-sourcing',
      title: 'Event sourcing recovery',
      locator: 'https://martinfowler.com/eaaDev/EventSourcing.html',
      license: 'unknown',
      mechanism: 'Rebuild state by replaying an append-only event log.',
      principle: 'Derived views are disposable; the log remains authoritative.',
      applicability: 'Mission journals that already store verification receipts.',
      reproducible: true
    }],
    evolution: cycle,
    candidateReports: reports,
    budget: { maxCostUnits: 2, maxExperiments: 1 },
    registry
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.hydration.recoveredVerifiedOutcomes, 1);
  assert.equal(result.decision.status, 'candidate_selected_for_review');
  assert.equal(result.decision.selectedCandidateId, 'hydrate');
  assert.equal(result.decision.candidates.find(item => item.candidateId === 'degraded').eligible, false);
  assert.ok(result.nextFrontier);
  assert.equal(result.modelCalls, 0);
});

test('intelligence cycle interrupt resumes from the journal without duplicating a finished cycle', async () => {
  const { journal } = await seedJournal('intel-cycle-2');
  const interrupted = await runMissionIntelligenceCycle({
    journal,
    missionId: 'mission-intel',
    projectId: 'project-intel',
    cycleId: 'intel-2',
    question: planInput.question,
    budget: { maxCostUnits: 2, maxExperiments: 1 },
    interruptAfter: 'hydrate'
  });
  assert.equal(interrupted.status, 'interrupted');
  assert.deepEqual(interrupted.checkpoint.completedSteps, ['observe', 'consolidate', 'hydrate']);
  const resumed = await runMissionIntelligenceCycle({
    journal,
    missionId: 'mission-intel',
    projectId: 'project-intel',
    cycleId: 'intel-2',
    question: planInput.question,
    budget: { maxCostUnits: 2, maxExperiments: 1 }
  });
  assert.equal(resumed.status, 'completed');
  assert.equal(resumed.hydration.recoveredVerifiedOutcomes, 1);
  const duplicate = await runMissionIntelligenceCycle({
    journal,
    missionId: 'mission-intel',
    projectId: 'project-intel',
    cycleId: 'intel-2',
    question: planInput.question,
    budget: { maxCostUnits: 2, maxExperiments: 1 }
  });
  assert.equal(duplicate.status, 'already_completed');
  assert.equal(duplicate.duplicateDelivery, true);
});
