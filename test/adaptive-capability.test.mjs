import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { RunJournal } from '../src/core/journal.mjs';
import { runAgent } from '../src/core/agent-loop.mjs';
import { createPatternEngine } from '../src/patterns/pattern-engine.mjs';
import { createCognitiveSkillEngine } from '../src/reality/cognitive-skill-engine.mjs';
import { attributeCognitiveSkillUse, closeCognitiveFlywheel } from '../src/reality/cognitive-flywheel.mjs';
import { auditCapabilityConnections } from '../src/core/capability-connection-audit.mjs';
import {
  acquireMissionCapability,
  identifyMissingCapability,
  revokeMissionCapability,
  rollbackMissionCapability
} from '../src/core/capability-acquisition.mjs';
import { createCapabilityAcquisitionTool } from '../src/core/capability-acquisition-tool.mjs';
import { selectLaboratoryObservation } from '../src/core/laboratory-observation-selection.mjs';
import { runLaboratoryEvolution } from '../src/core/laboratory-evolution.mjs';
import { compileMissionCapabilities } from '../src/core/mission-capability-compile.mjs';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { createMemoryMissionTaskStore, runMissionTaskGraph } from '../src/core/mission-task-scheduler.mjs';
import { runMissionIntelligenceCycle } from '../src/core/mission-intelligence-cycle.mjs';

const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
const allow = async () => ({ allowed: true });
const sha40 = 'a'.repeat(40);

async function repositoryAuditInput() {
  const runtime = createNyaNinjaRuntime({ runId: 'adaptive-audit' });
  const graph = runtime.getCapabilityGraph();
  const paths = [...new Set(graph.capabilities.flatMap(node =>
    (node.evidence ?? []).filter(item => item.kind === 'source').map(item => item.ref)))];
  const sourceFiles = [];
  for (const path of paths) {
    sourceFiles.push({ path, content: await readFile(new URL('../' + path, import.meta.url), 'utf8') });
  }
  return { graph, sourceFiles };
}

test('missing baseline evidence cannot establish measured improvement', () => {
  const attribution = attributeCognitiveSkillUse({
    journal: { entries: [] },
    retrieval: { output: { skillIds: ['skill-investigation-recovery'] }, seq: 1 },
    investigationResult: { status: 'completed', skillUsed: true },
    verification: { status: 'passed' },
    skillEngine: {
      getSkill: () => ({ status: 'proven_in_scope' }),
      evaluateApplicability: () => ({ applicable: true })
    }
  });
  assert.equal(attribution.successfulApplication, true);
  assert.equal(attribution.measuredImprovement, false);
  assert.equal(attribution.causalEvidence, false);
  assert.equal(attribution.verifiedEffect, false);
  assert.equal(attribution.baselineObserved, false);
});

test('measured improvement requires a failed baseline and verified treatment', () => {
  const attribution = attributeCognitiveSkillUse({
    journal: { entries: [] },
    retrieval: { output: { skillIds: ['skill-investigation-recovery'] }, seq: 1 },
    investigationResult: { status: 'completed', skillUsed: true },
    verification: { status: 'passed' },
    baselineCorrect: false,
    causalEvidence: true,
    skillEngine: {
      getSkill: () => ({ status: 'proven_in_scope' }),
      evaluateApplicability: () => ({ applicable: true })
    }
  });
  assert.equal(attribution.successfulApplication, true);
  assert.equal(attribution.measuredImprovement, true);
  assert.equal(attribution.causalEvidence, true);
  assert.equal(attribution.verifiedEffect, true);
});

test('flywheel close keeps later reuse unknown when no baseline was measured', async () => {
  const journal = new RunJournal({
    runId: 'adaptive-flywheel', projectId: 'project-adaptive', missionId: 'mission-adaptive'
  });
  const patternEngine = createPatternEngine({ journal });
  const skillEngine = createCognitiveSkillEngine({ journal, patternEngine, projectId: 'project-adaptive' });
  await journal.append({
    kind: 'cognition', name: 'skill.retrieval', status: 'ok',
    input: { goalDigest: 'x' },
    output: { skillIds: ['skill-investigation-recovery'], authority: 'reference_only' }
  });
  const closed = await closeCognitiveFlywheel({
    journal, skillEngine, projectId: 'project-adaptive', goal: 'Inspect GET /health',
    investigationResult: {
      schema: 'nyaninja/investigation-result/v1', status: 'completed',
      resultSha256: 'c'.repeat(64), skillUsed: true
    }
  });
  assert.equal(closed.attribution.verifiedEffect, false);
  assert.equal(closed.attribution.measuredImprovement, false);
});

test('capability connection audit reports descriptive claims against real repository source', async () => {
  const { graph, sourceFiles } = await repositoryAuditInput();
  const audit = auditCapabilityConnections({
    connections: graph.connections,
    sourceFiles,
    sourceRevision: 'adaptive-local',
    expectedRevision: 'adaptive-local'
  });
  assert.equal(audit.status, 'completed');
  assert.equal(audit.connectionCount, graph.connections.length);
  assert.equal(audit.sourcePresentCount + audit.descriptiveOnlyCount, graph.connections.length);
  assert.ok(audit.descriptiveOnlyCount >= 1);
  assert.equal(audit.grantsPermission, false);
});

test('bounded acquisition verifies, registers, reuses and revokes the audit capability', async () => {
  const registry = new ToolRegistry();
  const journal = new RunJournal({
    runId: 'adaptive-acquire', projectId: 'project-adaptive', missionId: 'mission-acquire'
  });
  assert.equal(identifyMissingCapability({
    requiredName: 'capability_connection_audit', registry
  }).missing, true);
  const acquired = await acquireMissionCapability({
    requiredName: 'capability_connection_audit',
    registry, journal, sourceRevision: 'rev-1', expectedRevision: 'rev-1',
    authorize: async () => ({ allowed: true })
  });
  assert.equal(acquired.status, 'acquired');
  assert.equal(registry.get('capability_connection_audit').availability, true);
  const { graph, sourceFiles } = await repositoryAuditInput();
  const first = await registry.get('capability_connection_audit').execute({
    connections: graph.connections, sourceFiles, sourceRevision: 'rev-1', expectedRevision: 'rev-1'
  });
  assert.equal(first.status, 'completed');
  const reused = await acquireMissionCapability({
    requiredName: 'capability_connection_audit',
    registry, journal, sourceRevision: 'rev-1', expectedRevision: 'rev-1',
    authorize: async () => ({ allowed: true })
  });
  assert.equal(reused.status, 'reused');
  const second = await registry.get('capability_connection_audit').execute({
    connections: graph.connections, sourceFiles, sourceRevision: 'rev-1', expectedRevision: 'rev-1'
  });
  assert.equal(second.auditDigest, first.auditDigest);
  revokeMissionCapability({ registry, acquired: acquired.acquired, reason: 'test-revoke' });
  assert.equal(registry.get('capability_connection_audit').availability, false);
});

test('acquisition fails closed for stale revision, corruption, environment, permission, budget and verification', async () => {
  const cases = [
    [{ staleRevision: true }, 'STALE_SOURCE_REVISION'],
    [{ corruptedArtifact: true }, 'CANDIDATE_TREE_DIGEST_MISMATCH'],
    [{ incompatibleEnvironment: true }, 'ENVIRONMENT_INCOMPATIBLE'],
    [{ deniedPermissions: true }, 'PERMISSION_DENIED'],
    [{ exhaustedBudget: true }, 'BUDGET_EXHAUSTED'],
    [{ failedVerification: true }, 'INDEPENDENT_VERIFICATION_FAILED']
  ];
  for (const [inject, reason] of cases) {
    const registry = new ToolRegistry();
    const result = await acquireMissionCapability({
      requiredName: 'capability_connection_audit',
      registry, sourceRevision: 'rev-1', expectedRevision: 'rev-1', inject,
      projectId: 'project-adaptive',
      authorize: async () => ({ allowed: true })
    });
    assert.equal(result.reason, reason);
    assert.equal(registry.get('capability_connection_audit'), null);
  }
  const registry = new ToolRegistry();
  const denied = await acquireMissionCapability({
    requiredName: 'capability_connection_audit',
    registry, sourceRevision: 'rev-1', permissions: ['workspace.write'],
    projectId: 'project-adaptive',
    authorize: async () => ({ allowed: true })
  });
  assert.equal(denied.reason, 'PERMISSION_EXPANSION_DENIED');
  const missingAuthorize = await acquireMissionCapability({
    requiredName: 'capability_connection_audit',
    registry: new ToolRegistry(), sourceRevision: 'rev-1', projectId: 'project-adaptive'
  });
  assert.equal(missingAuthorize.reason, 'PERMISSION_DENIED');
});

test('rollback disables an acquired capability without deleting the registry entry', async () => {
  const registry = new ToolRegistry();
  const acquired = await acquireMissionCapability({
    requiredName: 'capability_connection_audit',
    registry, sourceRevision: 'rev-1', expectedRevision: 'rev-1',
    projectId: 'project-adaptive',
    authorize: async () => ({ allowed: true })
  });
  const rolled = rollbackMissionCapability({ registry, name: acquired.name });
  assert.equal(rolled.status, 'rolled_back');
  assert.equal(registry.get('capability_connection_audit').availability, false);
});

test('laboratory observation selection prefers cheap discriminating reads and does not invent probabilities', () => {
  const selection = selectLaboratoryObservation({
    hypotheses: [
      { id: 'descriptive', statement: 'The connection is descriptive only.', uncertainty: 0.8 },
      { id: 'connected', statement: 'The connection is present in source.', uncertainty: 0.8 }
    ],
    observations: [
      { id: 'model-review', kind: 'model', costUnits: 8, discriminates: ['descriptive', 'connected'] },
      { id: 'source-read', kind: 'source_read', costUnits: 1, discriminates: ['descriptive', 'connected'] },
      { id: 'simulate', kind: 'simulation', costUnits: 6, discriminates: ['descriptive'] }
    ],
    priorEvidence: [{ questionId: 'descriptive', verdict: 'falsified', contradicts: true }],
    maxCostUnits: 8
  });
  assert.equal(selection.selectedObservationId, 'source-read');
  assert.equal(selection.cheapFirst, true);
  assert.equal(selection.replan, true);
  assert.equal(selection.calibrated, false);
  assert.equal(selection.manufacturedProbabilities, false);
  assert.equal(selection.modelCalls, 0);
});

test('laboratory evolution keeps the baseline immutable and never promotes production', async () => {
  const baselineFiles = [{ path: 'src/value.mjs', content: 'export const value = 1;\n' }];
  const input = {
    missionId: 'mission-evolve',
    projectId: 'project-adaptive',
    cycleId: 'evolve-1',
    baseSha: sha40,
    baselineFiles,
    parentWorldId: 'b'.repeat(64),
    sourceRevision: 'rev-1',
    environmentGenomeDigest: 'c'.repeat(64),
    expectedBenefit: 4,
    candidates: [
      {
        candidateId: 'keep-export', instanceId: 'keep-export-instance',
        hypothesis: 'Keep the export and add a verified comment.',
        variant: 'keep',
        files: [{ path: 'src/value.mjs', content: 'export const value = 1;\n// verified\n' }],
        requiredSubstrings: ['export const value = 1']
      },
      {
        candidateId: 'break-export', instanceId: 'break-export-instance',
        hypothesis: 'Remove the export.',
        variant: 'break',
        files: [{ path: 'src/value.mjs', content: 'const value = 1;\n' }],
        requiredSubstrings: ['export const value = 1']
      }
    ]
  };
  assert.equal((await runLaboratoryEvolution(input)).reason, 'INDEPENDENT_EVALUATOR_REQUIRED');
  let calls = 0;
  input.evaluateWorld = async ({ candidate, signal }) => {
    assert.equal(signal.aborted, false);
    calls++;
    const passed = candidate.candidateId === 'keep-export';
    return { evaluatorId: 'test-reviewer', independent: true, status: passed ? 'passed' : 'failed', score: passed ? 1 : 0 };
  };
  assert.equal((await runLaboratoryEvolution(input)).reason, 'TASK_AUTHORIZATION_REQUIRED');
  const deny = await runLaboratoryEvolution({ ...input, authorizeTask: async () => ({ allowed: false }) });
  assert.equal(deny.status, 'not_run');
  assert.equal(calls, 0);
  input.authorizeTask = async () => ({ allowed: true, approved: true });
  const result = await runLaboratoryEvolution(input);
  assert.equal(calls, 2);
  const missing = await runLaboratoryEvolution({ ...input, evaluateWorld: async () =>
    ({ status: 'passed', independent: true, evaluatorId: 'test-reviewer' }) });
  assert.equal(missing.status, 'not_run');
  assert.equal(missing.decision, undefined);
  assert.equal(result.productionPromoted, false);
  assert.equal(result.schedulerStatus, 'completed');
  assert.equal(result.decision.selectedCandidateId, 'keep-export');
  assert.equal(baselineFiles[0].content, 'export const value = 1;\n');
});

test('mission capability compile annotates the existing DAG without changing its digest', async () => {
  const compiled = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'mission-compile', projectId: 'project-adaptive',
      maxParallelism: 1,
      tasks: [{
        id: 'audit', goal: 'Audit capability connections',
        capability: { id: 'code', version: '1' }, risk: 'read',
        permissions: ['workspace.read'], dependsOn: [], context: {},
        resultSchema: 'nyaninja/task-result/v1'
      }]
    },
    capabilityProfiles: [{ id: 'code', version: '1', permissions: ['workspace.read'], maxRisk: 'read' }]
  });
  const runtime = createNyaNinjaRuntime({ runId: 'adaptive-compile' });
  const compiledDigest = compiled.planDigest;
  const annotation = compileMissionCapabilities({
    compiledPlan: compiled,
    capabilityGraph: runtime.getCapabilityGraph()
  });
  assert.equal(compiled.planDigest, compiledDigest);
  assert.equal(annotation.planDigest, compiledDigest);
  assert.equal(annotation.scheduler, 'existing_mission_task_scheduler');
  assert.equal(annotation.tasks[0].modelCallRequired, false);
  const scheduled = await runMissionTaskGraph({
    compiledPlan: compiled,
    store: createMemoryMissionTaskStore(),
    authorizeTask: async () => ({ allowed: true, approved: true }),
    executeTask: async ({ task }) => ({ taskId: task.id, ok: true }),
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest, independent: true })
  });
  assert.equal(scheduled.status, 'completed');
});

test('intelligence cycle can select a laboratory observation and evaluate isolated worlds', async () => {
  const journal = new RunJournal({
    runId: 'adaptive-intel', projectId: 'project-adaptive', missionId: 'mission-intel'
  });
  await journal.append({
    kind: 'tool', name: 'workspace_read_file', status: 'ok',
    input: { path: 'src/core/runtime.mjs' }, output: { sourceRead: true }
  });
  const result = await runMissionIntelligenceCycle({
    journal,
    missionId: 'mission-intel',
    projectId: 'project-adaptive',
    cycleId: 'adaptive-intel-1',
    question: 'Which claimed capability connections are present in source?',
    laboratoryHypotheses: [
      { id: 'descriptive', statement: 'Most claimed connections are descriptive only.' }
    ],
    laboratoryObservations: [
      { id: 'source-read', kind: 'source_read', costUnits: 1, discriminates: ['descriptive'] },
      { id: 'model-review', kind: 'model', costUnits: 8, discriminates: ['descriptive'] }
    ],
    laboratoryEvolution: {
      missionId: 'mission-intel',
      projectId: 'project-adaptive',
      cycleId: 'adaptive-evolve',
      baseSha: sha40,
      baselineFiles: [{ path: 'src/value.mjs', content: 'export const value = 1;\n' }],
      parentWorldId: 'b'.repeat(64),
      sourceRevision: 'rev-1',
      environmentGenomeDigest: 'c'.repeat(64),
      expectedBenefit: 4,
      candidates: [
        {
          candidateId: 'keep-export', instanceId: 'keep-export-instance',
          hypothesis: 'Keep the export.', variant: 'keep',
          files: [{ path: 'src/value.mjs', content: 'export const value = 1;\n// verified\n' }],
          requiredSubstrings: ['export const value = 1']
        },
        {
          candidateId: 'break-export', instanceId: 'break-export-instance',
          hypothesis: 'Remove the export.', variant: 'break',
          files: [{ path: 'src/value.mjs', content: 'const value = 1;\n' }],
          requiredSubstrings: ['export const value = 1']
        }
      ]
    },
    budget: { maxCostUnits: 8, maxExperiments: 2 }
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.observationSelection.selectedObservationId, 'source-read');
  assert.equal(result.laboratoryEvolution.productionPromoted, false);
  assert.equal(result.laboratoryEvolution.reason, 'INDEPENDENT_EVALUATOR_REQUIRED');
  assert.equal(result.decision, null);
});

test('Operator acquires the missing audit capability and returns a real repository result', async () => {
  const runtime = createNyaNinjaRuntime({
    runId: 'adaptive-operator', projectId: 'project-adaptive', missionId: 'mission-operator'
  });
  const registry = new ToolRegistry();
  registry.register(createCapabilityAcquisitionTool({
    registry, getJournal: () => runtime.journal,
    authorize: async () => ({ allowed: true })
  }));
  const { graph, sourceFiles } = await repositoryAuditInput();
  let step = 0;
  const result = await runAgent({
    runId: 'adaptive-operator',
    goal: 'Audit whether claimed capability-graph connections are present in this repository source.',
    registry,
    authorizeTool: allow,
    answerPolicy,
    journal: runtime.journal,
    model: {
      complete: async () => {
        step += 1;
        if (step === 1) {
          return {
            kind: 'tool_calls',
            calls: [{
              id: 'acquire-1', name: 'capability_acquire',
              arguments: { requiredName: 'capability_connection_audit', sourceRevision: 'adaptive-local' }
            }]
          };
        }
        if (step === 2) {
          return {
            kind: 'tool_calls',
            calls: [{
              id: 'audit-1', name: 'capability_connection_audit',
              arguments: {
                connections: graph.connections,
                sourcePaths: sourceFiles.map(file => file.path),
                sourceRevision: 'adaptive-local',
                expectedRevision: 'adaptive-local'
              }
            }]
          };
        }
        const receipt = runtime.journal.entries.find(entry =>
          entry.kind === 'tool' && entry.name === 'capability_connection_audit' && entry.status === 'ok');
        if (!receipt) return { kind: 'final', text: 'Capability connection audit did not complete.' };
        return {
          kind: 'final',
          text: 'Capability connection audit completed: ' +
            receipt.output.sourcePresentCount + ' source-present, ' +
            receipt.output.descriptiveOnlyCount + ' descriptive-only.'
        };
      }
    }
  });
  assert.equal(result.status, 'completed');
  assert.match(result.answer, /descriptive-only/);
  const audit = runtime.journal.entries.find(entry => entry.name === 'capability_connection_audit');
  assert.equal(audit.output.status, 'completed');
  assert.ok(audit.output.descriptiveOnlyCount >= 1);
  const reused = await acquireMissionCapability({
    requiredName: 'capability_connection_audit',
    registry, journal: runtime.journal, sourceRevision: 'adaptive-local', expectedRevision: 'adaptive-local',
    projectId: 'project-adaptive',
    authorize: async () => ({ allowed: true })
  });
  assert.equal(reused.status, 'reused');
});
