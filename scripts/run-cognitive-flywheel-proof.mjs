#!/usr/bin/env node
/**
 * Deterministic flywheel proof against this repository's real source.
 * Live-model autonomy is a separate evidence class and stays not_run here.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RunJournal } from '../src/core/journal.mjs';
import { createCognitiveSkillEngine } from '../src/reality/cognitive-skill-engine.mjs';
import {
  createLocalSourceObserver,
  independentlyVerifyInvestigation,
  runInvestigation
} from '../src/reality/investigation-runtime.mjs';
import {
  closeCognitiveFlywheel,
  createIndependentSkillVerifier,
  evaluateFlywheelStrategies,
  recordFlywheelPrediction
} from '../src/reality/cognitive-flywheel.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { runMissionIntelligencePulse } from '../src/core/mission-intelligence-pulse.mjs';
import { recordFrictionObservation, FRICTION_OBSERVATION_SCHEMA } from '../src/reality/friction-observation.mjs';
import { summarizePredictionCalibration } from '../src/reality/prediction-calibration.mjs';
import { rankResearchFrontier } from '../src/reality/research-frontier.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'artifacts/cognitive-flywheel-proof.json');
const digest = value => createHash('sha256').update(String(value)).digest('hex');

async function liveHealth(url) {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error('LIVE_HEALTH_HTTP_' + response.status);
  return response.json();
}

const observer = createLocalSourceObserver({ root: ROOT });
const memories = [];
const projectMemoryStore = {
  async list() { return memories; },
  async remember(input) {
    const row = {
      id: 'mem_' + String(memories.length + 1).padStart(12, '0'),
      kind: input.kind, status: 'active', projectId: input.projectId,
      metadata: input.metadata, text: input.text
    };
    memories.push(row);
    return { record: row };
  }
};

const first = createNyaNinjaRuntime({
  runId: 'flywheel-proof', projectId: 'project-flywheel-proof', missionId: 'mission-flywheel-proof',
  projectMemoryStore,
  verifyPatternProof: async ({ scope }) => ({
    verified: true, independent: true, status: 'passed', scope, verifierId: 'independent-pattern-proof'
  })
});
const journal = first.journal;
const patternEngine = first.patternEngine;

const trainGoal = 'Inspect GET /health in Neuralwiz/nyaninja and report where it is implemented.';
const baseline = await runInvestigation({
  goal: trainGoal, journal, observer, liveFetch: liveHealth, mode: 'baseline',
  projectId: 'project-flywheel-proof'
});
const baselineProof = await independentlyVerifyInvestigation({
  goal: trainGoal, result: baseline, observer, liveFetch: liveHealth
});

await recordFlywheelPrediction({
  journal, projectId: 'project-flywheel-proof', goal: trainGoal, phase: 'recovery'
});
const recovered = await runInvestigation({
  goal: trainGoal, journal, observer, liveFetch: liveHealth, mode: 'recover',
  projectId: 'project-flywheel-proof'
});
const skillEngine = createCognitiveSkillEngine({
  journal, patternEngine, projectId: 'project-flywheel-proof',
  verifySkill: createIndependentSkillVerifier({
    journal, observer, liveFetch: liveHealth, goal: trainGoal, investigationResult: recovered
  }),
  persistSkill: async ({ skill, receipt }) => {
    await projectMemoryStore.remember({
      projectId: 'project-flywheel-proof', kind: 'lesson', status: 'active',
      text: ('Skill ' + skill.skillId + ': ' + skill.title).slice(0, 390),
      by: 'agent', source: { missionId: 'mission-flywheel-proof', runId: 'flywheel-proof' },
      metadata: {
        schema: 'nyaninja/cognitive-skill-memory/v1', projectId: 'project-flywheel-proof', skill,
        verificationStatus: 'passed', independentVerifier: true,
        proofDigest: skill.proofDigest ?? skill.skillSha256,
        sourceReceipt: { runId: 'flywheel-proof', receiptId: receipt.id, receiptHash: receipt.hash }
      }
    });
  }
});

const closed = await closeCognitiveFlywheel({
  journal, skillEngine, projectId: 'project-flywheel-proof',
  goal: trainGoal, observer, liveFetch: liveHealth, investigationResult: recovered
});

const degraded = await closeCognitiveFlywheel({
  journal, skillEngine, projectId: 'project-flywheel-proof',
  goal: trainGoal, observer, liveFetch: liveHealth, investigationResult: baseline
});

const pulse = await runMissionIntelligencePulse({
  journal, missionId: 'mission-flywheel-proof', projectId: 'project-flywheel-proof', backoffMs: 1
});
const failed = journal.entries.find(entry => entry.kind === 'tool' && entry.status === 'failed');
if (failed) {
  await recordFrictionObservation({
    journal,
    observation: {
      schema: FRICTION_OBSERVATION_SCHEMA,
      missionId: 'mission-flywheel-proof',
      kind: 'missing_capability',
      claim: 'Live model reuse of crystallized skills remains unmeasured without Delegated Intelligence credentials.',
      citedReceipts: [{ id: failed.id, hash: failed.hash }]
    }
  });
}
const woken = await runMissionIntelligencePulse({
  journal, missionId: 'mission-flywheel-proof', projectId: 'project-flywheel-proof', backoffMs: 1
});

const restarted = createNyaNinjaRuntime({
  runId: 'flywheel-proof-restart', projectId: 'project-flywheel-proof', missionId: 'mission-later',
  projectMemoryStore,
  verifyPatternProof: async ({ scope }) => ({
    verified: true, independent: true, status: 'passed', scope, verifierId: 'independent-pattern-proof'
  })
});
await restarted.patternEngine.hydrateProjectMemory(await projectMemoryStore.list(), { projectId: 'project-flywheel-proof' });
await restarted.cognitiveSkillEngine.hydrateProjectMemory(await projectMemoryStore.list(), { projectId: 'project-flywheel-proof' });
const laterSkills = await restarted.cognitiveSkillEngine.retrieveSkills({ query: 'Find GET /api/credits' });
const laterGoal = 'Find GET /api/credits in Neuralwiz/nyaninja';
await recordFlywheelPrediction({
  journal: restarted.journal, projectId: 'project-flywheel-proof', goal: laterGoal,
  reusedSkillIds: laterSkills.map(item => item.skillId), phase: 'reuse'
});
const later = await runInvestigation({
  goal: laterGoal, journal: restarted.journal, observer, mode: 'candidate',
  skill: laterSkills[0] ?? null, skillEngine: restarted.cognitiveSkillEngine,
  projectId: 'project-flywheel-proof'
});
const laterProof = await independentlyVerifyInvestigation({
  goal: laterGoal, result: later, observer
});
await restarted.journal.append({
  kind: 'cognition', name: 'skill.retrieval', status: 'ok',
  input: { goalDigest: digest(laterGoal) },
  output: { skillIds: laterSkills.map(item => item.skillId), authority: 'reference_only' }
});
const laterClosed = await closeCognitiveFlywheel({
  journal: restarted.journal, skillEngine: restarted.cognitiveSkillEngine,
  projectId: 'project-flywheel-proof', goal: laterGoal, observer, investigationResult: later
});

let modelSawSkill = false;
const registry = new ToolRegistry().register({
  name: 'read_project', version: '1.0.0', description: 'Read project files.',
  risk: 'read', capabilities: ['project.read'], effects: ['workspace.read'],
  execute: async () => ({ ok: true })
});
await restarted.runAgent({
  runId: 'flywheel-proof-restart',
  goal: laterGoal,
  registry,
  authorizeTool: async () => ({ allowed: true }),
  answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
  model: {
    complete: async input => {
      modelSawSkill = input.messages.some(item =>
        String(item.content ?? '').includes('Relevant verified investigation skills'));
      return { kind: 'final', text: 'observed' };
    }
  }
});

async function measureCase(goal) {
  const caseJournal = new RunJournal({
    runId: 'flywheel-case-' + digest(goal).slice(0, 10),
    projectId: 'project-flywheel-proof', missionId: 'mission-flywheel-proof'
  });
  const baselineCase = await runInvestigation({
    goal, journal: caseJournal, observer, mode: 'baseline', projectId: 'project-flywheel-proof'
  });
  const baselineCaseProof = await independentlyVerifyInvestigation({ goal, result: baselineCase, observer });
  const treatmentCase = await runInvestigation({
    goal, journal: caseJournal, observer, mode: 'candidate',
    skill: laterSkills[0] ?? null, skillEngine: restarted.cognitiveSkillEngine,
    projectId: 'project-flywheel-proof'
  });
  const treatmentCaseProof = await independentlyVerifyInvestigation({ goal, result: treatmentCase, observer });
  return {
    caseId: digest(goal).slice(0, 16),
    goal,
    baselineCorrect: baselineCaseProof.status === 'passed',
    treatmentCorrect: treatmentCaseProof.status === 'passed',
    baselineObservations: baselineCase.observations,
    treatmentObservations: treatmentCase.observations,
    baselineLatencyMs: baselineCase.latencyMs,
    treatmentLatencyMs: treatmentCase.latencyMs
  };
}

const discovery = [];
for (const goal of [
  'Inspect GET /health in Neuralwiz/nyaninja and report where it is implemented.',
  'Find GET /api/credits in Neuralwiz/nyaninja',
  'Inspect GET /api/connections/github/callback in Neuralwiz/nyaninja and report where it is implemented.'
]) discovery.push(await measureCase(goal));
const holdout = [];
for (const goal of [
  'Inspect GET /v1/workspace in Neuralwiz/nyaninja and report where it is implemented.',
  'Inspect GET /live in Neuralwiz/nyaninja and report where it is implemented.'
]) holdout.push(await measureCase(goal));

const compared = await evaluateFlywheelStrategies({
  journal, projectId: 'project-flywheel-proof', runId: 'flywheel-proof',
  baseSha: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  discovery, holdout,
  baselineScore: baselineProof.status === 'passed' ? 1 : 0,
  recoveredScore: closed.verificationStatus === 'passed' ? 1 : 0,
  degradedScore: baselineProof.status === 'passed' ? 1 : 0
});

await restarted.journal.append({
  kind: 'cognition', name: 'skill.retrieval', status: 'ok',
  input: { goalDigest: digest(laterGoal) },
  output: { skillIds: laterSkills.map(item => item.skillId), authority: 'reference_only' }
});
await restarted.journal.append({
  kind: 'tool', name: 'workspace_search', status: 'ok',
  input: { query: laterGoal },
  output: { matchCount: 0, matches: [], digest: digest('applied-empty-search') }
});
const worsened = await runInvestigation({
  goal: laterGoal, journal: restarted.journal, observer, mode: 'baseline',
  projectId: 'project-flywheel-proof'
});
const degradedReuse = await closeCognitiveFlywheel({
  journal: restarted.journal, skillEngine: restarted.cognitiveSkillEngine,
  projectId: 'project-flywheel-proof', goal: laterGoal, observer,
  investigationResult: worsened
});
const withheld = await restarted.cognitiveSkillEngine.retrieveSkills({ query: laterGoal });

const calibration = await summarizePredictionCalibration({
  journal, projectId: 'project-flywheel-proof'
});
const frontier = rankResearchFrontier({
  questions: [{
    id: 'live-model-skill-reuse',
    question: 'Does the same live language model reuse a crystallized skill after runtime restart?',
    frequency: 0.7, consequence: 0.85, uncertainty: 0.9,
    potentialImprovement: 0.8, experimentCostUnits: 3
  }, {
    id: 'health-literal-miss',
    question: 'When a route investigation fails a literal path read, which observation recovers the implementation?',
    frequency: 0.8, consequence: 0.8, uncertainty: recovered.status === 'completed' ? 0.3 : 0.8,
    potentialImprovement: 0.75, experimentCostUnits: 2
  }]
});

let liveHealthObservation = { status: 'not_run' };
try {
  const live = await liveHealth('https://nyaninja.cryptchat.chat/health');
  liveHealthObservation = { status: 'observed', tag: live?.version?.tag ?? null, ok: live?.ok === true };
} catch (error) {
  liveHealthObservation = { status: 'not_run', reason: String(error?.message ?? error).slice(0, 120) };
}

const report = {
  schema: 'nyaninja/cognitive-flywheel-proof/v1',
  modelCalls: 0,
  liveDelegatedIntelligence: 'not_run',
  liveHealthObservation,
  baseline: {
    correct: baselineProof.status === 'passed',
    falseConclusion: baseline.falseConclusion === true,
    observations: baseline.observations,
    latencyMs: baseline.latencyMs
  },
  recovered: {
    correct: closed.verificationStatus === 'passed',
    observations: recovered.observations,
    latencyMs: recovered.latencyMs,
    skillStatus: closed.admittedStatus
  },
  degradedRejected: degraded.admittedStatus !== 'proven_in_scope' && baselineProof.status !== 'passed',
  pulse: { first: pulse.status, afterFriction: woken.status, nextQuestionId: woken.nextQuestionId },
  restartReuse: {
    skills: laterSkills.length,
    correct: laterProof.status === 'passed',
    modelSawSkill,
    laterClosed: laterClosed.verificationStatus,
    predictionResolved: laterClosed.predictionResolved === true
  },
  generalization: {
    discoveryCorrect: discovery.filter(item => item.treatmentCorrect).length,
    holdoutCorrect: holdout.filter(item => item.treatmentCorrect).length,
    holdoutCases: holdout.length
  },
  negativeTransfer: {
    degradedReuse: degradedReuse.degraded === true,
    withheldAfterWorsening: withheld.length === 0
  },
  strategyComparison: {
    causalStatus: compared.causal.status,
    selectedCandidateId: compared.decision.selectedCandidateId,
    degradedEligible: compared.decision.candidates.find(item => item.candidateId === 'literal-repeat')?.eligible === true
  },
  cost: {
    baselineObservations: baseline.observations,
    recoveredObservations: recovered.observations,
    laterObservations: later.observations,
    modelCalls: 0
  },
  latencyMs: {
    baseline: baseline.latencyMs,
    recovered: recovered.latencyMs,
    later: later.latencyMs
  },
  informationGain: {
    baselineFalseConclusion: baseline.falseConclusion === true,
    recoveredImplementation: recovered.implementation?.path ?? null,
    laterImplementation: later.implementation?.path ?? null
  },
  calibration: {
    recorded: calibration.recorded,
    resolved: calibration.resolved,
    hitRate: calibration.hitRate
  },
  frontierSelected: frontier.selected,
  persistedRecords: memories.length,
  gates: {
    baselineFailed: baselineProof.status !== 'passed',
    recoveredPassed: closed.verificationStatus === 'passed' && closed.admittedStatus === 'proven_in_scope',
    degradedRejected: degraded.admittedStatus !== 'proven_in_scope',
    pulseWokeOnFriction: woken.status === 'completed' && woken.duplicateDelivery !== true,
    restartReuse: laterSkills.length === 1 && laterProof.status === 'passed' && modelSawSkill === true,
    causalHoldout: compared.causal.status === 'admitted',
    evolutionRejectedDegraded: compared.decision.selectedCandidateId === 'content-recovery',
    worsenedReuseWithheld: degradedReuse.degraded === true && withheld.length === 0
  }
};
report.passed = Object.values(report.gates).every(Boolean);
await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ passed: report.passed, gates: report.gates, liveHealth: liveHealthObservation, artifact: OUT }, null, 2));
if (!report.passed) process.exit(1);
