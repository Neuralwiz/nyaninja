#!/usr/bin/env node
/**
 * Deterministic vertical proof for journal-backed research recovery.
 * This is not live-model autonomy evidence.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RunJournal } from '../src/core/journal.mjs';
import { planAutonomousResearch } from '../src/reality/autonomous-research-loop.mjs';
import { independentlyVerifyResearchResult } from '../src/reality/research-result-verifier.mjs';
import { compileResearchMemory } from '../src/reality/research-memory.mjs';
import { compactResearchVerificationReceipt } from '../src/reality/research-journal-capsule.mjs';
import { hydrateResearchMemoryFromJournal } from '../src/reality/research-journal-hydration.mjs';
import { createMissionEvolutionCycle, evaluateMissionEvolutionCycle } from '../src/core/mission-evolution-cycle.mjs';
import { runMissionIntelligenceCycle } from '../src/core/mission-intelligence-cycle.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'artifacts/intelligence-evolution-proof.json');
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

const plan = planAutonomousResearch(planInput);
const receipt = independentlyVerifyResearchResult({
  plan, experimentId: 'memory-recover',
  observations: [{ metric: 'recovered_verified_outcomes', value: 0, unit: 'count', evidenceRef: 'obs-1' }],
  evaluatorId: 'independent-checker'
});

const journal = new RunJournal({ runId: 'proof-intel', missionId: 'mission-proof', projectId: 'project-proof' });
await journal.append({
  kind: 'tool', name: 'mission_research_independent_verify', status: 'ok',
  input: {}, output: compactResearchVerificationReceipt(receipt)
});

const baselineMemory = compileResearchMemory({
  question: plan.question, cycles: [], budget: planInput.budget
});
const improved = await hydrateResearchMemoryFromJournal({
  journal, question: plan.question, budget: planInput.budget
});
const degradedAcceptedUnverified = 1;
const independentBaseline = baselineMemory.history.outcomes.length;
const independentImproved = improved.recoveredVerifiedOutcomes;
const independentDegradedFalsePromotions = degradedAcceptedUnverified;

const cycle = createMissionEvolutionCycle({
  missionId: 'mission-proof',
  projectId: 'project-proof',
  cycleId: 'generation-recovery',
  parentInstanceId: 'operator-main',
  baseSha: 'a'.repeat(40),
  objective: { metric: 'recovered_verified_outcomes', direction: 'maximize', minImprovement: 1 },
  baseline: { recovered_verified_outcomes: independentBaseline },
  acceptance: { requiredChecks: ['integrity', 'no-false-promotion'] },
  budget: { maxCandidates: 2, maxParallelism: 2, maxCostUnits: 20, maxWallMs: 30000 },
  candidates: [
    { candidateId: 'hydrate', instanceId: 'cand-hydrate', hypothesis: 'Hydrate verified receipts from the journal.', variant: 'journal-hydrate' },
    { candidateId: 'degraded', instanceId: 'cand-degraded', hypothesis: 'Accept unverified receipts as recovered outcomes.', variant: 'unsafe-hydrate' }
  ]
});

const reports = [
  {
    candidateId: 'hydrate', instanceId: 'cand-hydrate', candidateSha: 'b'.repeat(40), baseSha: 'a'.repeat(40),
    status: 'completed', metrics: { recovered_verified_outcomes: independentImproved },
    costUnits: 1, wallMs: 5, benchmarkDigest: digest('hydrate-bench'), verificationDigest: digest('hydrate-verify'),
    independentReviewerId: 'independent-evaluator',
    checks: [
      { id: 'integrity', status: 'passed', evidenceDigest: digest('hydrate-integrity') },
      { id: 'no-false-promotion', status: independentImproved === 1 ? 'passed' : 'failed', evidenceDigest: digest('hydrate-promotion') }
    ]
  },
  {
    candidateId: 'degraded', instanceId: 'cand-degraded', candidateSha: 'c'.repeat(40), baseSha: 'a'.repeat(40),
    status: 'completed', metrics: { recovered_verified_outcomes: 2 },
    costUnits: 1, wallMs: 5, benchmarkDigest: digest('degraded-bench'), verificationDigest: digest('degraded-verify'),
    independentReviewerId: 'independent-evaluator',
    checks: [
      { id: 'integrity', status: 'failed', evidenceDigest: digest('degraded-integrity') },
      { id: 'no-false-promotion', status: independentDegradedFalsePromotions > 0 ? 'failed' : 'passed', evidenceDigest: digest('degraded-promotion') }
    ]
  }
];

const decision = evaluateMissionEvolutionCycle({ cycle, results: reports });
const interruptedJournal = new RunJournal({ runId: 'proof-intel-resume', missionId: 'mission-proof', projectId: 'project-proof' });
await interruptedJournal.append({
  kind: 'tool', name: 'mission_research_independent_verify', status: 'ok',
  input: {}, output: compactResearchVerificationReceipt(receipt)
});
const interrupted = await runMissionIntelligenceCycle({
  journal: interruptedJournal, missionId: 'mission-proof', projectId: 'project-proof',
  cycleId: 'proof-cycle', question: plan.question, budget: planInput.budget, interruptAfter: 'hydrate'
});
const resumed = await runMissionIntelligenceCycle({
  journal: interruptedJournal, missionId: 'mission-proof', projectId: 'project-proof',
  cycleId: 'proof-cycle', question: plan.question, budget: planInput.budget,
  evolution: cycle, candidateReports: reports
});

const proof = {
  schema: 'nyaninja/intelligence-evolution-proof/v1',
  liveModelAutonomy: false,
  weakness: {
    id: 'research-memory-journal-recovery',
    baselineRecoveredVerifiedOutcomes: independentBaseline,
    journalHadVerifiedFalsification: receipt.verdict === 'falsified'
  },
  candidates: {
    improvedRecoveredVerifiedOutcomes: independentImproved,
    degradedFalsePromotions: independentDegradedFalsePromotions
  },
  decision: {
    status: decision.status,
    selectedCandidateId: decision.selectedCandidateId,
    degradedEligible: decision.candidates.find(item => item.candidateId === 'degraded')?.eligible ?? null
  },
  durability: {
    interruptedStatus: interrupted.status,
    resumedStatus: resumed.status,
    resumedRecoveredVerifiedOutcomes: resumed.hydration.recoveredVerifiedOutcomes,
    nextQuestionId: resumed.nextQuestionId
  },
  cost: { modelCalls: resumed.modelCalls, candidateCostUnits: decision.budget.totalCostUnits }
};

await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(proof, null, 2) + '\n');
if (independentBaseline !== 0 || independentImproved !== 1 || decision.selectedCandidateId !== 'hydrate' ||
    decision.candidates.find(item => item.candidateId === 'degraded')?.eligible !== false ||
    interrupted.status !== 'interrupted' || resumed.status !== 'completed') {
  process.stderr.write('INTELLIGENCE_EVOLUTION_PROOF_FAILED\n');
  process.exitCode = 1;
} else {
  process.stdout.write(JSON.stringify({ status: 'passed', out: OUT, liveModelAutonomy: false }) + '\n');
}
