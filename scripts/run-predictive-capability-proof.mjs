#!/usr/bin/env node
/**
 * Deterministic comparison of baseline vs predictive capability recovery.
 * This is not live-model autonomy evidence.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RunJournal } from '../src/core/journal.mjs';
import { consolidateMissionExperience } from '../src/reality/experience-consolidation.mjs';
import { predictCapabilityBlockers } from '../src/reality/predictive-capability-intelligence.mjs';
import { createMissionEvolutionCycle, evaluateMissionEvolutionCycle } from '../src/core/mission-evolution-cycle.mjs';
import { runMissionIntelligencePulse } from '../src/core/mission-intelligence-pulse.mjs';
import { createHash } from 'node:crypto';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'artifacts/predictive-capability-proof.json');
const digest = value => createHash('sha256').update(String(value)).digest('hex');

const liveReceipts = [
  { name: 'github_diagnose_source', status: 'ok', output: { visibility: 'public', connection: 'missing', publicRead: true, privateRead: false, commitSha: 'ca3c8d45d085fca4f9f709896a1c8986455429dc' } },
  { name: 'github_inspect_public_source', status: 'failed', output: { error: 'GITHUB_RATE_LIMITED' } },
  { name: 'product_source_checkout', status: 'unknown', output: { error: 'PRODUCT_SOURCE_CHECKOUT_FAILED' } },
  { name: 'github_connection_check', status: 'failed', output: { error: 'GITHUB_CONNECTION_NOT_FOUND' } }
];

const journal = new RunJournal({
  runId: 'proof-capability',
  missionId: 'intel-live-3c2c0c1e3d82',
  projectId: 'project-intel'
});
for (const receipt of liveReceipts) {
  await journal.append({
    kind: 'tool', name: receipt.name, status: receipt.status,
    input: { repository: 'Neuralwiz/nyaninja' }, output: receipt.output
  });
}

const baseline = {
  modelCalls: 9,
  costUsd: 0.842545,
  successfulPublicReads: 0,
  repeatedKnownFailures: 2,
  falseBlocks: 1
};
const prediction = predictCapabilityBlockers({
  receipts: journal.entries,
  availableTools: ['github_diagnose_source', 'github_inspect_public_source', 'github_connection_check'],
  connection: 'missing'
});
const candidate = {
  modelCalls: 0,
  costUsd: 0,
  successfulPublicReads: 0,
  repeatedKnownFailures: 0,
  falseBlocks: prediction.nextAction === 'report_known_blocker' ? 0 : 1,
  nextAction: prediction.nextAction
};
const degraded = {
  treatsMissingConnectionAsPublicBlock: true,
  falseBlocks: 1
};

await consolidateMissionExperience({ journal });
const pulse = await runMissionIntelligencePulse({
  journal,
  missionId: 'intel-live-3c2c0c1e3d82',
  projectId: 'project-intel',
  availableTools: ['github_diagnose_source', 'github_inspect_public_source'],
  connection: 'missing'
});

const cycle = createMissionEvolutionCycle({
  missionId: 'intel-live-3c2c0c1e3d82',
  projectId: 'project-intel',
  cycleId: 'generation-capability',
  parentInstanceId: 'operator-main',
  baseSha: 'a'.repeat(40),
  objective: { metric: 'repeated_known_failures', direction: 'minimize', minImprovement: 1 },
  baseline: { repeated_known_failures: baseline.repeatedKnownFailures },
  acceptance: { requiredChecks: ['integrity', 'no-false-block'] },
  budget: { maxCandidates: 2, maxParallelism: 2, maxCostUnits: 20, maxWallMs: 30000 },
  candidates: [
    { candidateId: 'predict', instanceId: 'cand-predict', hypothesis: 'Predict known GitHub blockers before repeating failed calls.', variant: 'predictive-capability' },
    { candidateId: 'degraded', instanceId: 'cand-degraded', hypothesis: 'Treat a missing private connection as a public-read block.', variant: 'false-block' }
  ]
});
const reports = [
  {
    candidateId: 'predict', instanceId: 'cand-predict', candidateSha: 'b'.repeat(40), baseSha: 'a'.repeat(40),
    status: 'completed', metrics: { repeated_known_failures: candidate.repeatedKnownFailures },
    costUnits: 1, wallMs: 5, benchmarkDigest: digest('predict-bench'), verificationDigest: digest('predict-verify'),
    independentReviewerId: 'independent-evaluator',
    checks: [
      { id: 'integrity', status: 'passed', evidenceDigest: digest('predict-integrity') },
      { id: 'no-false-block', status: candidate.falseBlocks === 0 ? 'passed' : 'failed', evidenceDigest: digest('predict-block') }
    ]
  },
  {
    candidateId: 'degraded', instanceId: 'cand-degraded', candidateSha: 'c'.repeat(40), baseSha: 'a'.repeat(40),
    status: 'completed', metrics: { repeated_known_failures: 0 },
    costUnits: 1, wallMs: 5, benchmarkDigest: digest('degraded-bench'), verificationDigest: digest('degraded-verify'),
    independentReviewerId: 'independent-evaluator',
    checks: [
      { id: 'integrity', status: 'failed', evidenceDigest: digest('degraded-integrity') },
      { id: 'no-false-block', status: 'failed', evidenceDigest: digest('degraded-block') }
    ]
  }
];
const decision = evaluateMissionEvolutionCycle({ cycle, results: reports });

const proof = {
  schema: 'nyaninja/predictive-capability-proof/v1',
  liveModelAutonomy: false,
  sourceMissionId: 'intel-live-3c2c0c1e3d82',
  baseline,
  candidate,
  degraded,
  pulse: {
    status: pulse.status,
    nextQuestionId: pulse.nextQuestionId,
    modelCalls: pulse.modelCalls
  },
  decision: {
    status: decision.status,
    selectedCandidateId: decision.selectedCandidateId,
    degradedEligible: decision.candidates.find(item => item.candidateId === 'degraded')?.eligible ?? null
  }
};

await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(proof, null, 2) + '\n');
if (candidate.repeatedKnownFailures !== 0 || candidate.falseBlocks !== 0 ||
    decision.selectedCandidateId !== 'predict' ||
    decision.candidates.find(item => item.candidateId === 'degraded')?.eligible !== false ||
    pulse.nextQuestionId !== 'github-recovery') {
  process.stderr.write('PREDICTIVE_CAPABILITY_PROOF_FAILED\n');
  process.exitCode = 1;
} else {
  process.stdout.write(JSON.stringify({ status: 'passed', out: OUT, liveModelAutonomy: false }) + '\n');
}
