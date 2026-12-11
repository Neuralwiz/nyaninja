import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { RunJournal } from '../src/core/journal.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { createProjectNyaNinjaRuntime } from '../src/runner/runtime-factory.mjs';
import {
  CAUSAL_EXPERIMENT_SCHEMA, causalExperimentDigest, evaluateCausalExperiment,
  findCausalLessons, recordCausalExperiment
} from '../src/reality/causal-learning.mjs';

const d = value => createHash('sha256').update(value).digest('hex');
const conditions = {
  environmentDigest: d('environment'), evaluatorDigest: d('evaluator'),
  toolchainDigest: d('toolchain'), randomizationDigest: d('randomization'),
  controlSetDigest: d('controls')
};
const baselineSourceDigest = d('baseline-source'), treatmentSourceDigest = d('treatment-source');
function pair(caseId, base, treatment) {
  return {
    caseId, inputDigest: d('input:' + caseId),
    baseline: {
      status: 'passed', metric: base, sourceDigest: baselineSourceDigest,
      artifactDigest: d('base-artifact:' + caseId), evidenceDigest: d('base-evidence:' + caseId),
      ...conditions
    },
    treatment: {
      status: 'passed', metric: treatment, sourceDigest: treatmentSourceDigest,
      artifactDigest: d('treatment-artifact:' + caseId), evidenceDigest: d('treatment-evidence:' + caseId),
      ...conditions
    }
  };
}
function experiment() {
  const input = {
    schema: CAUSAL_EXPERIMENT_SCHEMA, projectId: 'project-a', runId: 'run-a',
    createdAt: '2026-12-11T00:00:00.000Z',
    hypothesis: {
      id: 'hypothesis-a', statement: 'The bounded cache removes repeated parsing overhead.',
      taskType: 'performance-repair', failureSignature: 'repeated-parse',
      metricId: 'latency-ms', direction: 'lower', minEffect: 5
    },
    intervention: {
      id: 'intervention-a', description: 'Cache parsed immutable schema.',
      patchDigest: d('patch'), baselineSourceDigest, treatmentSourceDigest
    },
    conditions,
    discovery: [pair('case-1', 100, 80), pair('case-2', 110, 90), pair('case-3', 120, 100)],
    holdout: [pair('holdout-1', 130, 108), pair('holdout-2', 140, 115)]
  };
  input.verifier = {
    status: 'passed', independent: true, id: 'independent-verifier',
    experimentDigest: causalExperimentDigest(input), evidenceDigest: d('verifier-evidence'),
    verifiedAt: '2026-12-11T00:05:00.000Z'
  };
  return input;
}

test('admits a lesson only after matched replications and unseen holdout agree', () => {
  const result = evaluateCausalExperiment(experiment());
  assert.equal(result.status, 'admitted');
  assert.equal(result.lesson.claim, 'causal_under_declared_conditions');
  assert.equal(result.discovery.pairs, 3);
  assert.equal(result.holdout.pairs, 2);
  assert.equal(result.holdout.thresholdPassed, true);
});

test('rejects holdout leakage and mismatched execution conditions', () => {
  const leaked = experiment();
  leaked.holdout[0].inputDigest = leaked.discovery[0].inputDigest;
  assert.throws(() => evaluateCausalExperiment(leaked), /CAUSAL_HOLDOUT_LEAKAGE/);
  const mismatched = experiment();
  mismatched.holdout[0].treatment.environmentDigest = d('other-environment');
  assert.throws(() => evaluateCausalExperiment(mismatched), /CAUSAL_EXPERIMENT_CONDITIONS_MISMATCH/);
});

test('rejects a treatment that does not reproduce its effect on holdout', () => {
  const input = experiment();
  input.holdout[1].treatment.metric = input.holdout[1].baseline.metric + 20;
  input.verifier.experimentDigest = causalExperimentDigest(input);
  const result = evaluateCausalExperiment(input);
  assert.equal(result.status, 'rejected');
  assert.equal(result.reason, 'EFFECT_DID_NOT_REPLICATE_ON_HOLDOUT');
});

test('records admitted lessons in the shared journal and retrieves only exact-scope matches', async () => {
  const journal = new RunJournal({ runId: 'run-a', projectId: 'project-a' });
  const result = await recordCausalExperiment({ journal, experiment: experiment() });
  assert.equal(result.status, 'admitted');
  assert.equal(await journal.verify(), true);
  const lessons = await findCausalLessons({
    journal, projectId: 'project-a', taskType: 'performance-repair',
    failureSignature: 'repeated-parse', ...conditions
  });
  assert.equal(lessons.length, 1);
  assert.equal(lessons[0].lessonId, result.lesson.lessonId);
  const mismatch = await findCausalLessons({
    journal, projectId: 'project-a', taskType: 'performance-repair',
    failureSignature: 'different-failure', ...conditions
  });
  assert.equal(mismatch.length, 0);
});

test('rejects a verifier that is not independent or does not attest the exact experiment', () => {
  const input = experiment();
  input.verifier.independent = false;
  const result = evaluateCausalExperiment(input);
  assert.equal(result.status, 'rejected');
  assert.equal(result.reason, 'INDEPENDENT_VERIFIER_ATTESTATION_MISSING_OR_MISMATCHED');
});

test('NyaNinja runtime exposes causal learning through its one authoritative journal', async () => {
  const app = createNyaNinjaRuntime({ runId: 'runtime-causal-test', projectId: 'project-a' });
  const recorded = await app.recordCausalExperiment(experiment());
  assert.equal(recorded.status, 'admitted');
  const lessons = await app.findCausalLessons({
    projectId: 'project-a', taskType: 'performance-repair',
    failureSignature: 'repeated-parse', ...conditions
  });
  assert.equal(lessons.length, 1);
  assert.equal(lessons[0].lessonId, recorded.lesson.lessonId);
  assert.equal(await app.journal.verify(), true);
});

test('binds verifier attestation to project and run identity', () => {
  const input = experiment();
  input.projectId = 'different-project';
  const result = evaluateCausalExperiment(input);
  assert.equal(result.status, 'rejected');
  assert.equal(result.reason, 'INDEPENDENT_VERIFIER_ATTESTATION_MISSING_OR_MISMATCHED');
});

test('rejects arms that do not preserve randomization and control-set conditions', () => {
  const input = experiment();
  input.discovery[0].treatment.randomizationDigest = d('different-randomization');
  assert.throws(() => evaluateCausalExperiment(input), /CAUSAL_EXPERIMENT_CONDITIONS_MISMATCH/);
  const controlMismatch = experiment();
  controlMismatch.holdout[0].baseline.controlSetDigest = d('different-controls');
  assert.throws(() => evaluateCausalExperiment(controlMismatch), /CAUSAL_EXPERIMENT_CONDITIONS_MISMATCH/);
});

test('persists admitted lessons in project memory and makes them available to a later run', async () => {
  const records = [];
  const projectMemoryStore = {
    async remember(input) {
      const record = { id: 'mem_causal00001', kind: input.kind, text: input.text, status: 'active', metadata: input.metadata };
      records.push(record);
      return { created: true, record };
    },
    async list() { return structuredClone(records); }
  };
  const first = createNyaNinjaRuntime({
    runId: 'causal-run-one', projectId: 'project-a', missionId: 'mission-one', projectMemoryStore
  });
  const recorded = await first.recordCausalExperiment(experiment());
  assert.equal(recorded.status, 'admitted');
  assert.equal(recorded.projectMemoryPersistence.status, 'persisted');
  const second = createNyaNinjaRuntime({
    runId: 'causal-run-two', projectId: 'project-a', missionId: 'mission-two', projectMemoryStore
  });
  const lessons = await second.findCausalLessons({
    projectId: 'project-a', taskType: 'performance-repair',
    failureSignature: 'repeated-parse', ...conditions
  });
  assert.equal(lessons.length, 1);
  assert.equal(lessons[0].lessonId, recorded.lesson.lessonId);
  assert.equal(await second.journal.verify(), true);
});

test('project runtime persists causal lessons through the RepairCoordinator boundary across runs', async () => {
  const journalRows = new Map();
  const memories = [];
  const coordinator = {
    async appendJournalEntry({ key, value }) {
      if (journalRows.has(key)) throw new Error('JOURNAL_APPEND_ONLY');
      journalRows.set(key, structuredClone(value));
    },
    async listJournalEntries({ prefix }) {
      return [...journalRows.entries()].filter(([key]) => key.startsWith(prefix))
        .sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => structuredClone(value));
    },
    async getAgentIdempotency() { return null; },
    async createAgentIdempotency() {},
    async updateAgentIdempotency() {},
    async listProjectMemory({ projectId }) {
      return structuredClone(memories.filter(record => record.projectId === projectId));
    },
    async rememberProjectMemory(input) {
      const record = {
        id: 'mem_' + String(memories.length + 1).padStart(12, '0'),
        projectId: input.projectId, kind: input.kind, text: input.text,
        status: 'active', metadata: input.metadata, source: input.source
      };
      memories.push(record);
      return { created: true, record: structuredClone(record) };
    }
  };
  const first = await createProjectNyaNinjaRuntime({
    runId: 'durable-causal-one', coordinator, projectId: 'project-a', missionId: 'mission-one'
  });
  const recorded = await first.recordCausalExperiment(experiment());
  assert.equal(recorded.status, 'admitted');
  assert.equal(recorded.projectMemoryPersistence.status, 'persisted');
  const second = await createProjectNyaNinjaRuntime({
    runId: 'durable-causal-two', coordinator, projectId: 'project-a', missionId: 'mission-two'
  });
  const lessons = await second.findCausalLessons({
    projectId: 'project-a', taskType: 'performance-repair',
    failureSignature: 'repeated-parse', ...conditions
  });
  assert.equal(lessons.length, 1);
  assert.equal(lessons[0].lessonId, recorded.lesson.lessonId);
  assert.equal(await second.journal.verify(), true);
});
