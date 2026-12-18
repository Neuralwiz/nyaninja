import test from 'node:test';
import assert from 'node:assert/strict';
import { createMissionEvolutionCycle } from '../src/core/mission-evolution-cycle.mjs';
import { createMissionEvolutionTaskPlan } from '../src/core/mission-evolution-task-plan.mjs';
import { verifyCompiledMissionPlan } from '../src/core/mission-task-graph.mjs';

const cycle = () => createMissionEvolutionCycle({
  missionId: 'mission-evolve-plan',
  projectId: 'project-evolution-lab',
  cycleId: 'generation-plan-1',
  parentInstanceId: 'operator-main',
  baseSha: 'a'.repeat(40),
  objective: { metric: 'verified_tasks', direction: 'maximize', minImprovement: 1 },
  baseline: { verified_tasks: 10 },
  acceptance: { requiredChecks: ['security', 'regression'] },
  budget: { maxCandidates: 3, maxParallelism: 3, maxCostUnits: 1000, maxWallMs: 300000 },
  candidates: [
    { candidateId: 'candidate-a', instanceId: 'nya-a', hypothesis: 'Improve context reconstruction.', variant: 'context' },
    { candidateId: 'candidate-b', instanceId: 'nya-b', hypothesis: 'Improve tool composition.', variant: 'tools' },
    { candidateId: 'candidate-c', instanceId: 'nya-c', hypothesis: 'Improve verification.', variant: 'verify' }
  ]
});
const candidateCapability = {
  id: 'evolution_candidate', version: '1.0.0',
  permissions: ['workspace.snapshot.write', 'runner.execute'],
  maxRisk: 'write', approvalRequired: false
};
const evaluatorCapability = {
  id: 'evolution_evaluator', version: '1.0.0',
  permissions: ['evidence.read'],
  maxRisk: 'read', approvalRequired: false
};

test('evolution candidates compile into bounded parallel Mission tasks and one dependent evaluator', () => {
  const { plan, capabilityProfiles } = createMissionEvolutionTaskPlan({
    cycle: cycle(),
    candidateCapability, candidatePermissions: ['workspace.snapshot.write', 'runner.execute'],
    evaluatorCapability, evaluatorPermissions: ['evidence.read']
  });
  assert.equal(verifyCompiledMissionPlan(plan), true);
  assert.equal(plan.maxParallelism, 3);
  assert.equal(plan.tasks.length, 4);
  const candidates = plan.tasks.filter(task => task.id.startsWith('candidate_'));
  const evaluator = plan.tasks.find(task => task.id === 'evaluate_generation');
  assert.equal(candidates.length, 3);
  assert.equal(candidates.every(task => task.risk === 'write' && task.dependsOn.length === 0), true);
  assert.deepEqual(evaluator.dependsOn, ['candidate_001', 'candidate_002', 'candidate_003']);
  assert.equal(evaluator.risk, 'read');
  assert.equal(evaluator.context.inputBindings.length, 3);
  assert.equal(capabilityProfiles.length, 2);
});

test('evolution task plan rejects candidate write permissions outside trusted profile', () => {
  assert.throws(() => createMissionEvolutionTaskPlan({
    cycle: cycle(),
    candidateCapability, candidatePermissions: ['production.deploy'],
    evaluatorCapability, evaluatorPermissions: ['evidence.read']
  }), { message: 'MISSION_EVOLUTION_TASK_PERMISSION_ESCALATION' });
});

test('evolution task plan rejects a candidate profile without write risk', () => {
  assert.throws(() => createMissionEvolutionTaskPlan({
    cycle: cycle(),
    candidateCapability: { ...candidateCapability, maxRisk: 'read' },
    candidatePermissions: ['workspace.snapshot.write'],
    evaluatorCapability, evaluatorPermissions: ['evidence.read']
  }), { message: 'MISSION_EVOLUTION_CANDIDATE_CAPABILITY_INVALID' });
});

test('evolution evaluator must be read-only and use a distinct capability profile', () => {
  assert.throws(() => createMissionEvolutionTaskPlan({
    cycle: cycle(),
    candidateCapability,
    candidatePermissions: ['workspace.snapshot.write'],
    evaluatorCapability: { ...evaluatorCapability, maxRisk: 'write' },
    evaluatorPermissions: ['evidence.read']
  }), { message: 'MISSION_EVOLUTION_EVALUATOR_CAPABILITY_INVALID' });
  assert.throws(() => createMissionEvolutionTaskPlan({
    cycle: cycle(),
    candidateCapability,
    candidatePermissions: ['workspace.snapshot.write'],
    evaluatorCapability: candidateCapability,
    evaluatorPermissions: ['workspace.snapshot.write']
  }), { message: 'MISSION_EVOLUTION_CAPABILITY_PROFILES_MUST_BE_DISTINCT' });
});
