#!/usr/bin/env node
/**
 * Fixture acceptance for the cognitive computational fabric.
 * This is deterministic loop evidence, not live-model autonomy and not a deploy.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyCognitiveDelta, proveIncrementalAgainstClean } from '../src/core/cognitive-delta.mjs';
import { projectNegativeKnowledge, strategyBlockedByNegativeKnowledge } from '../src/core/negative-knowledge.mjs';
import { analyzeMissionTrajectory } from '../src/core/mission-trajectory.mjs';
import { critiqueEngineeringCandidate } from '../src/core/engineering-invariant-critic.mjs';
import { createMissionEvolutionCycle, evaluateMissionEvolutionCycle } from '../src/core/mission-evolution-cycle.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'artifacts/cognitive-fabric-acceptance.json');
const sha256 = value => createHash('sha256').update(value).digest('hex');

const baselineFiles = [
  { path: 'lib/runtime.mjs', content: 'export const run = () => true;\n' },
  { path: 'lib/format.mjs', content: 'export const format = value => String(value);\n' },
  { path: 'test/runtime.test.mjs', content: "import { run } from '../lib/runtime.mjs';\n" }
];

const evidence = [
  { id: 'obs-runtime', kind: 'observation', path: 'lib/runtime.mjs', contentSha256: sha256(baselineFiles[0].content), verificationStatus: 'passed' },
  { id: 'obs-format', kind: 'observation', path: 'lib/format.mjs', contentSha256: sha256(baselineFiles[1].content), verificationStatus: 'passed' }
];

const delta = applyCognitiveDelta({
  files: baselineFiles,
  edits: [{ path: 'lib/runtime.mjs', op: 'replace', content: 'export const run = () => false;\n' }],
  evidence
});
const proof = proveIncrementalAgainstClean(delta);

const knowledge = projectNegativeKnowledge({
  receipts: [
    { id: 'fail-1', kind: 'tool', name: 'terminal_exec', status: 'failed', input: { command: 'npm test' }, output: { status: 'failed', reason: 'ASSERTION' } },
    { id: 'infra-1', kind: 'tool', name: 'github_inspect_source', status: 'timed_out', input: { path: 'lib/runtime.mjs' }, output: { status: 'timed_out' } }
  ],
  workspaceRevision: 1
});

const trajectory = analyzeMissionTrajectory({
  receipts: [
    { kind: 'tool', name: 'workspace_read_file', status: 'failed', input: { path: 'lib/runtime.mjs' }, output: { status: 'failed' } },
    { kind: 'tool', name: 'workspace_write_file', status: 'failed', input: { path: 'lib/runtime.mjs' }, output: { status: 'failed' } },
    { kind: 'tool', name: 'workspace_read_file', status: 'failed', input: { path: 'lib/runtime.mjs' }, output: { status: 'failed' } }
  ],
  verificationStatus: 'failed'
});

const critic = critiqueEngineeringCandidate({
  edits: [{
    path: 'test/runtime.test.mjs',
    before: baselineFiles[2].content + 'assert.equal(true, true);\n',
    content: baselineFiles[2].content
  }]
});

const digest = 'a'.repeat(64);
const cycle = createMissionEvolutionCycle({
  missionId: 'fabric-mission',
  projectId: 'fabric-project',
  cycleId: 'fabric-cycle',
  parentInstanceId: 'parent-instance',
  baseSha: 'b'.repeat(40),
  baseline: { score: 1 },
  objective: { metric: 'score', direction: 'maximize', minImprovement: 1 },
  budget: { maxCandidates: 2, maxParallelism: 2, maxCostUnits: 10, maxWallMs: 1000 },
  acceptance: { requiredChecks: ['independent'] },
  candidates: [
    { candidateId: 'keep', instanceId: 'instance-keep', hypothesis: 'Keep the measured baseline.', variant: 'baseline-keep' },
    { candidateId: 'improve', instanceId: 'instance-improve', hypothesis: 'Use the independently measured improvement.', variant: 'measured-improve' }
  ]
});

const decision = evaluateMissionEvolutionCycle({
  cycle,
  results: [
    {
      candidateId: 'keep', instanceId: 'instance-keep', candidateSha: 'c'.repeat(40), baseSha: cycle.baseSha,
      status: 'completed', benchmarkDigest: digest, verificationDigest: digest, independentReviewerId: 'reviewer-a',
      costUnits: 1, wallMs: 10, metrics: { score: 1 },
      checks: [{ id: 'independent', status: 'passed', evidenceDigest: digest }]
    },
    {
      candidateId: 'improve', instanceId: 'instance-improve', candidateSha: 'd'.repeat(40), baseSha: cycle.baseSha,
      status: 'completed', benchmarkDigest: digest, verificationDigest: digest, independentReviewerId: 'reviewer-b',
      costUnits: 1, wallMs: 10, metrics: { score: 3 },
      checks: [{ id: 'independent', status: 'passed', evidenceDigest: digest }]
    }
  ]
});

const checks = {
  incrementalMatchedClean: proof.status === 'matched',
  unaffectedEvidencePreserved: delta.preserved.includes('obs-format') && delta.invalidated.includes('obs-runtime'),
  strategyDisproofBound: strategyBlockedByNegativeKnowledge(knowledge, {
    tool: 'terminal_exec', workspaceRevision: 1, input: { command: 'npm test' }
  }) === true,
  infrastructureNotDisproof: knowledge.infrastructureCount === 1,
  trajectoryChangedStrategy: trajectory.nextAction === 'change_strategy',
  weakenedCandidateRejected: critic.ok === false,
  measuredCandidateSelected: decision.selectedCandidateId === 'improve',
  unmeasuredNotSelected: decision.candidates.every(candidate => candidate.verificationDigest === digest)
};

const passed = Object.values(checks).every(Boolean);
const report = {
  schema: 'nyaninja/cognitive-fabric-acceptance/v1',
  status: passed ? 'passed' : 'failed',
  liveModelAutonomy: 'not_run',
  productionDeploy: 'not_run',
  checks,
  metrics: {
    preservedEvidence: delta.preserved.length,
    invalidatedEvidence: delta.invalidated.length,
    repeatedWorkAvoided: delta.preserved.length,
    invalidCacheReuse: proof.status === 'matched' ? 0 : 1
  }
};

await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report));
if (!passed) process.exit(1);
