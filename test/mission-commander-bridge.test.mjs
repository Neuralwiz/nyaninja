import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { createCommanderMissionBridge, commitCommanderMissionPlan, createRegistryMissionVerifier } from '../src/core/mission-commander-bridge.mjs';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { RunJournal, canonicalJson } from '../src/core/journal.mjs';
import { readMissionRequirementControl } from '../src/core/mission-requirement-control.mjs';
import { botProfileAssignmentsDigest } from '../src/core/bot-profiles.mjs';

const profiles = [{ id: 'research', version: '1', permissions: ['web.read'], maxRisk: 'read' }];
const compiledPlan = compileMissionPlan({
  plan: {
    schema: 'nyaninja/mission-plan/v1',
    projectId: 'project-1', missionId: 'mission-1', maxParallelism: 1,
    tasks: [{
      id: 'inspect', goal: 'Inspect the current state',
      capability: { id: 'research', version: '1' }, risk: 'read',
      permissions: ['web.read'], dependsOn: [], context: { toolArguments: { query: 'status' } },
      resultSchema: 'nyaninja/task-result/v1'
    }]
  },
  capabilityProfiles: profiles
});
const registry = new ToolRegistry();
registry.register({
  name: 'read_probe', version: '1.0.0', description: 'Read probe',
  risk: 'read', capabilities: ['web.read'], effects: ['network.read'],
  inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
  execute: async ({ query }) => ({ answer: query })
});
const bindings = [{
  capabilityId: 'research', capabilityVersion: '1', toolName: 'read_probe',
  toolVersion: '1.0.0', permissions: ['web.read'], toolCapabilities: ['web.read']
}];
function fixture({ state = 'planned', plan = compiledPlan, result = { status: 'completed' }, botProfileDigest = null, capabilityProfileDigest = null, missionExecutionBindingDigest = null, currentProfileDigests = null } = {}) {
  const events = [];
  let mission = {
    projectId: 'project-1', missionId: 'mission-1', state,
    compiledPlan: plan, planDigest: plan?.planDigest, botProfileDigest, capabilityProfileDigest, missionExecutionBindingDigest
  };
  const permits = new Map();
  const coordinator = {
    async getMission() { return structuredClone(mission); },
    async getMissionExecutionProfileDigests() { return structuredClone(currentProfileDigests); },
    async listMissionEvents() { return structuredClone(events); },
    async getOwnerPermit({ permitId }) {
      const permit = permits.get(permitId);
      return permit ? structuredClone(permit) : null;
    },
    async appendMissionEvent(event) {
      events.push(structuredClone(event));
      if (event.type === 'mission.execution_started') mission.state = 'executing';
      if (event.type === 'mission.approval_required') {
        mission.state = 'waiting_for_approval';
        mission.waitingReason = event.payload.reason;
        mission.resumeState = 'executing';
        mission.pendingApproval = {
          permitId: event.payload.permitId,
          taskId: event.payload.taskId,
          actionDigest: event.payload.actionDigest,
          planDigest: event.payload.planDigest,
          toolName: event.payload.toolName ?? null,
          expiresAt: event.payload.expiresAt
        };
      }
      if (event.type === 'mission.approval_granted') {
        mission.state = mission.resumeState ?? 'executing';
        mission.resumeState = null;
        mission.waitingReason = null;
        mission.pendingApproval = null;
      }
      if (event.type === 'mission.approval_denied') {
        mission.state = 'paused';
        mission.pendingApproval = null;
      }
      if (event.type === 'mission.verification_started') mission.state = 'verifying';
      if (event.type === 'mission.completed') mission.state = 'completed';
      return { created: true };
    }
  };
  const calls = [];
  let nextResult = result;
  const runtime = {
    async runMissionTaskGraph(input) {
      calls.push(input);
      if (nextResult?.status === 'awaiting_approval' && input.compiledPlan?.tasks?.[0]) {
        await input.authorizeTask({
          task: structuredClone(input.compiledPlan.tasks[0]),
          missionId: input.compiledPlan.missionId,
          projectId: input.compiledPlan.projectId,
          planDigest: input.compiledPlan.planDigest
        });
      }
      return nextResult;
    }
  };
  return {
    coordinator, runtime, events, calls, permits,
    setResult(value) { nextResult = value; }
  };
}
const adapters = {
  authorizeTask: async () => ({ allowed: true, approved: true }),
  verifyTask: async () => ({ status: 'passed' })
};

test('Commander executes only the committed Durable Object plan and advances mission lifecycle on verified completion', async () => {
  const f = fixture();
  const bridge = createCommanderMissionBridge({ ...f, registry, bindings, ...adapters });
  const result = await bridge.executeCommitted({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'completed');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].compiledPlan.planDigest, compiledPlan.planDigest);
  assert.deepEqual(f.events.map(event => event.type), [
    'mission.execution_started', 'mission.verification_started', 'mission.completed'
  ]);
  assert.equal(f.events.at(-1).payload.planDigest, compiledPlan.planDigest);
});

test('Commander never marks a mission complete when task verification is pending', async () => {
  const f = fixture({ result: { status: 'needs_verification', reason: 'VERIFIER_NOT_RUN' } });
  const bridge = createCommanderMissionBridge({ ...f, registry, bindings, ...adapters });
  const result = await bridge.executeCommitted({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'needs_verification');
  assert.deepEqual(f.events.map(event => event.type), ['mission.execution_started']);
});

test('Commander persists an approval pause and resumes the same committed mission after the exact permit is approved', async () => {
  const f = fixture({ result: {
    status: 'awaiting_approval', taskId: 'inspect', reason: 'OWNER_APPROVAL_REQUIRED'
  } });
  const permit = {
    permitId: 'p_1234567890123456',
    projectId: 'project-1',
    missionId: 'mission-1',
    ownerId: 'project-1',
    actionDigest: 'a'.repeat(64),
    status: 'pending',
    expiresAt: '2026-12-07T00:00:00.000Z'
  };
  f.permits.set(permit.permitId, permit);
  const bridge = createCommanderMissionBridge({
    ...f, registry, bindings,
    authorizeTask: async () => ({
      allowed: false, approved: false, reason: 'OWNER_APPROVAL_REQUIRED',
      permitId: permit.permitId
    }),
    verifyTask: async () => ({ status: 'passed' })
  });

  const paused = await bridge.executeCommitted({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(paused.status, 'awaiting_approval');
  assert.equal(f.events.at(-1).type, 'mission.approval_required');
  assert.equal(f.events.at(-1).payload.permitId, permit.permitId);
  assert.equal(f.events.at(-1).payload.actionDigest, permit.actionDigest);
  const pausedMission = await f.coordinator.getMission({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(pausedMission.state, 'waiting_for_approval');
  assert.equal(pausedMission.pendingApproval.permitId, permit.permitId);
  assert.equal(pausedMission.pendingApproval.actionDigest, permit.actionDigest);

  f.permits.set(permit.permitId, { ...permit, status: 'approved' });
  f.setResult({ status: 'completed' });
  const resumed = await bridge.executeCommitted({ projectId: 'project-1', missionId: 'mission-1' });

  assert.equal(resumed.status, 'completed');
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].compiledPlan.planDigest, compiledPlan.planDigest);
  assert.equal(f.calls[1].compiledPlan.planDigest, compiledPlan.planDigest);
  assert.equal(f.events.find(event => event.type === 'mission.approval_granted').payload.permitId, permit.permitId);
  assert.deepEqual(f.events.map(event => event.type), [
    'mission.execution_started',
    'mission.approval_required',
    'mission.approval_granted',
    'mission.verification_started',
    'mission.completed'
  ]);
});

test('Commander rejects invalid committed plans before invoking the runtime', async () => {
  const f = fixture({ plan: { ...compiledPlan, planDigest: '0'.repeat(64) } });
  const bridge = createCommanderMissionBridge({ ...f, registry, bindings, ...adapters });
  await assert.rejects(
    bridge.executeCommitted({ projectId: 'project-1', missionId: 'mission-1' }),
    /COMMANDER_COMMITTED_PLAN_INVALID/
  );
  assert.equal(f.calls.length, 0);
  assert.equal(f.events.length, 0);
});

test('Commander refuses terminal or unplanned mission states without dispatching', async () => {
  const f = fixture({ state: 'paused' });
  const bridge = createCommanderMissionBridge({ ...f, registry, bindings, ...adapters });
  const result = await bridge.executeCommitted({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'COMMANDER_MISSION_STATE_NOT_EXECUTABLE');
  assert.equal(f.calls.length, 0);
});


test('Commander commits the model plan through the authoritative Durable Object compiler', async () => {
  let appended;
  const coordinator = {
    async appendMissionEvent(event) {
      appended = event;
      return {
        created: true,
        mission: {
          state: 'planned',
          planDigest: compiledPlan.planDigest,
          compiledPlan
        }
      };
    }
  };
  const result = await commitCommanderMissionPlan({
    coordinator, projectId: 'project-1', missionId: 'mission-1',
    runId: 'run-1',
    plan: {
      schema: 'nyaninja/mission-plan/v1',
      projectId: 'project-1', missionId: 'mission-1',
      maxParallelism: 1, tasks: [{ id: 'inspect' }]
    }
  });
  assert.equal(appended.type, 'mission.plan_committed');
  assert.equal(appended.actor.kind, 'operator');
  assert.equal(appended.idempotencyKey, 'chat-plan:run-1');
  assert.equal(result.planDigest, compiledPlan.planDigest);
  assert.equal(result.taskCount, 1);
  assert.equal(result.state, 'planned');
  assert.match(result.planDigest, /^[a-f0-9]{64}$/);
});

test('Commander appends digest-bound requirement evidence only after independent verification', async () => {
  const intent = 'Build a web app with a searchable project list.';
  const contractBody = {
    schema: 'nyaninja/requirement-contract/v1', intent,
    objectives: [{ id: 'search-projects', sourceText: 'searchable project list', outcome: 'Search filters the list', importance: 0.9 }],
    sourceDigest: createHash('sha256').update(intent).digest('hex')
  };
  const requirementContract = {
    ...contractBody,
    digest: createHash('sha256').update(JSON.stringify(contractBody)).digest('hex')
  };
  const plan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', projectId: 'project-1', missionId: 'mission-1',
      maxParallelism: 1,
      tasks: [{ id: 'build-search', goal: 'Build searchable project list', requirementIds: ['search-projects'],
        capability: { id: 'research', version: '1' }, risk: 'read', permissions: ['web.read'],
        dependsOn: [], context: { toolArguments: { query: 'build' } }, resultSchema: 'nyaninja/task-result/v1' }]
    }, capabilityProfiles: profiles
  });
  const journal = new RunJournal({
    runId: 'run-evidence', projectId: 'project-1', missionId: 'mission-1'
  });
  let mission = { projectId: 'project-1', missionId: 'mission-1', state: 'planned',
    compiledPlan: plan, planDigest: plan.planDigest, requirementContract };
  const coordinator = {
    async getMission() { return structuredClone(mission); },
    async appendMissionEvent(event) {
      if (event.type === 'mission.execution_started') mission.state = 'executing';
      if (event.type === 'mission.verification_started') mission.state = 'verifying';
      if (event.type === 'mission.completed') mission.state = 'completed';
      return { created: true, mission: structuredClone(mission) };
    }
  };
  const runtime = {
    runId: 'run-evidence', journal,
    async runMissionTaskGraph() {
      return { status: 'completed', taskStates: {
        'build-search': {
          status: 'completed',
          result: { artifactDigest: 'a'.repeat(64) },
          resultDigest: 'b'.repeat(64),
          verification: { status: 'passed', evaluatorDigest: 'c'.repeat(64) }
        }
      } };
    }
  };
  const bridge = createCommanderMissionBridge({
    coordinator, runtime, registry, bindings,
    authorizeTask: async () => ({ allowed: true, approved: true }),
    verifyTask: async () => ({ status: 'passed' })
  });
  const result = await bridge.executeCommitted({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'completed');
  assert.equal(result.requirementEvidenceRecorded, 1);
  assert.equal(journal.entries.filter(entry => entry.kind === 'evidence').length, 1);
  const evidence = journal.entries.find(entry => entry.kind === 'evidence').input.evidence;
  assert.equal(evidence.subject.id, 'search-projects');
  assert.equal(evidence.digests.source, requirementContract.sourceDigest);
  assert.equal(evidence.digests.artifact, 'a'.repeat(64));
  assert.equal(evidence.digests.evaluator, 'c'.repeat(64));
  assert.ok(evidence.references.some(ref => ref.kind === 'mission_plan' && ref.digest === plan.planDigest));
  assert.ok(evidence.references.some(ref => ref.kind === 'mission_task' && ref.digest === 'b'.repeat(64)));
});

test('Commander refuses a plan that silently omits a registered owner requirement', async () => {
  let appended = false;
  const coordinator = {
    async getMission() {
      return { requirementContract: { objectives: [{ id: 'auth', sourceText: 'sign-in' }, { id: 'search', sourceText: 'search' }] } };
    },
    async appendMissionEvent() { appended = true; }
  };
  await assert.rejects(commitCommanderMissionPlan({
    coordinator, projectId: 'project-1', missionId: 'mission-1', runId: 'run-2',
    plan: { schema: 'nyaninja/mission-plan/v1', projectId: 'project-1', missionId: 'mission-1',
      maxParallelism: 1, tasks: [{ id: 'inspect', requirementIds: ['auth'] }] }
  }), /COMMANDER_PLAN_REQUIREMENT_MAPPING_INCOMPLETE/);
  assert.equal(appended, false);
});

test('Commander rejects unknown requirement IDs even when all registered objectives are mapped', async () => {
  let appended = false;
  const coordinator = {
    async getMission() {
      return { requirementContract: { objectives: [{ id: 'search' }] } };
    },
    async appendMissionEvent() { appended = true; }
  };
  await assert.rejects(commitCommanderMissionPlan({
    coordinator, projectId: 'project-1', missionId: 'mission-1', runId: 'run-unknown',
    plan: { schema: 'nyaninja/mission-plan/v1', projectId: 'project-1', missionId: 'mission-1',
      maxParallelism: 1, tasks: [{ id: 'inspect', requirementIds: ['search', 'auth'] }] }
  }), /COMMANDER_PLAN_REQUIREMENT_MAPPING_UNKNOWN/);
  assert.equal(appended, false);
});

test('Commander plan commit rejects project or mission identity substitution', async () => {
  let calls = 0;
  await assert.rejects(commitCommanderMissionPlan({
    coordinator: { appendMissionEvent: async () => { calls++; } },
    projectId: 'project-1', missionId: 'mission-1', runId: 'run-1',
    plan: { projectId: 'other-project', missionId: 'mission-1' }
  }), /COMMANDER_PLAN_IDENTITY_MISMATCH/);
  assert.equal(calls, 0);
});



test('mission verifier uses a distinct, exact-version, read-only registered tool and binds the result digest', async () => {
  const tools = new ToolRegistry();
  tools.register({
    name: 'read_probe', version: '1.0.0', description: 'Executor',
    risk: 'read', capabilities: ['web.read'], effects: ['network.read'],
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
    execute: async () => ({ answer: 'ok' })
  });
  let verifierInput;
  tools.register({
    name: 'verify_probe', version: '2.0.0', description: 'Independent verifier',
    risk: 'read', capabilities: ['mission.verify'], effects: ['verification.read'],
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'object' }, result: { type: 'object' },
        resultDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        missionId: { type: 'string' }, projectId: { type: 'string' }, planDigest: { type: 'string' }
      },
      required: ['task', 'result', 'resultDigest', 'missionId', 'projectId', 'planDigest'],
      additionalProperties: false
    },
    outputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['passed', 'failed', 'not_run'] },
        resultDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        verifier: { type: 'string' }
      },
      required: ['status', 'resultDigest', 'verifier'],
      additionalProperties: false
    },
    execute: async input => {
      verifierInput = input;
      return { status: 'passed', resultDigest: input.resultDigest, verifier: 'verify_probe@2.0.0' };
    }
  });
  const verify = createRegistryMissionVerifier({
    registry: tools,
    executionBindings: bindings,
    verifierBindings: [{
      capabilityId: 'research', capabilityVersion: '1',
      toolName: 'verify_probe', toolVersion: '2.0.0', toolCapabilities: ['mission.verify']
    }]
  });
  const result = await verify({
    task: compiledPlan.tasks[0], result: { answer: 'status' },
    resultDigest: 'a'.repeat(64), missionId: 'mission-1',
    projectId: 'project-1', planDigest: compiledPlan.planDigest
  });
  assert.equal(result.status, 'passed');
  assert.equal(result.resultDigest, 'a'.repeat(64));
  assert.match(result.evaluatorDigest, /^[a-f0-9]{64}$/);
  assert.equal(verifierInput.task.id, 'inspect');
});

test('mission verifier idempotency is scoped to the exact task and stable on retry', async () => {
  const contexts = [];
  const tools = new ToolRegistry();
  tools.register({
    name: 'verify_probe', version: '2.0.0', description: 'Independent verifier',
    risk: 'read', capabilities: ['mission.verify'], effects: ['verification.read'],
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'object' }, result: { type: 'object' },
        resultDigest: { type: 'string', pattern: '^[a-f0-9]{64}
  const verify = createRegistryMissionVerifier({
    registry,
    executionBindings: bindings,
    verifierBindings: [{
      capabilityId: 'research', capabilityVersion: '1',
      toolName: 'read_probe', toolVersion: '1.0.0', toolCapabilities: ['web.read']
    }]
  });
  const result = await verify({
    task: compiledPlan.tasks[0], result: { answer: 'status' },
    resultDigest: 'b'.repeat(64), missionId: 'mission-1',
    projectId: 'project-1', planDigest: compiledPlan.planDigest
  });
  assert.equal(result.status, 'not_run');
  assert.equal(result.reason, 'MISSION_VERIFIER_NOT_INDEPENDENT');
});



test('Commander persists bounded task transitions into the canonical Mission event stream', async () => {
  const f = fixture();
  const runtime = {
    async runMissionTaskGraph({ onEvent }) {
      await onEvent({
        type: 'mission.task_started', taskId: 'inspect', claimId: 'claim-commander-1',
        missionId: 'mission-1', projectId: 'project-1', planDigest: compiledPlan.planDigest
      });
      await onEvent({
        type: 'mission.task_completed', taskId: 'inspect', claimId: 'claim-commander-1',
        resultDigest: 'a'.repeat(64), verification: 'passed',
        missionId: 'mission-1', projectId: 'project-1', planDigest: compiledPlan.planDigest
      });
      return { status: 'completed' };
    }
  };
  const bridge = createCommanderMissionBridge({ ...f, runtime, registry, bindings, ...adapters });
  const result = await bridge.executeCommitted({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'completed');
  const activity = f.events.filter(event => event.type === 'mission.task_activity');
  assert.equal(activity.length, 2);
  assert.deepEqual(activity.map(event => event.payload.activity), ['task_started', 'task_completed']);
  assert.equal(activity[0].payload.planDigest, compiledPlan.planDigest);
  assert.equal(activity[1].payload.resultDigest, 'a'.repeat(64));
  assert.equal(activity[1].payload.verificationStatus, 'passed');
  assert.ok(activity.every(event => event.idempotencyKey.startsWith('mission-task:')));
  assert.ok(activity.every(event => event.idempotencyKey.length <= 160));
  assert.ok(activity.every(event => !Object.hasOwn(event.payload, 'result')));
});


test('Commander blocks completion when a mapped requirement task has no artifact-bound evidence', async () => {
  const intent = 'Build a web app with a searchable project list.';
  const contractBody = {
    schema: 'nyaninja/requirement-contract/v1', intent,
    objectives: [{ id: 'search-projects', sourceText: 'searchable project list', outcome: 'Search filters the list', importance: 0.9 }],
    sourceDigest: createHash('sha256').update(intent).digest('hex')
  };
  const requirementContract = {
    ...contractBody,
    digest: createHash('sha256').update(JSON.stringify(contractBody)).digest('hex')
  };
  const plan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', projectId: 'project-1', missionId: 'mission-1',
      maxParallelism: 1,
      tasks: [{ id: 'build-search', goal: 'Build searchable project list', requirementIds: ['search-projects'],
        capability: { id: 'research', version: '1' }, risk: 'read', permissions: ['web.read'],
        dependsOn: [], context: { toolArguments: { query: 'build' } }, resultSchema: 'nyaninja/task-result/v1' }]
    }, capabilityProfiles: profiles
  });
  const journal = new RunJournal({ runId: 'run-incomplete', projectId: 'project-1', missionId: 'mission-1' });
  let mission = { projectId: 'project-1', missionId: 'mission-1', state: 'planned',
    compiledPlan: plan, planDigest: plan.planDigest, requirementContract };
  const coordinator = {
    async getMission() { return structuredClone(mission); },
    async appendMissionEvent(event) {
      if (event.type === 'mission.execution_started') mission.state = 'executing';
      if (event.type === 'mission.verification_started') mission.state = 'verifying';
      if (event.type === 'mission.completed') mission.state = 'completed';
      return { created: true, mission: structuredClone(mission) };
    }
  };
  const runtime = {
    runId: 'run-incomplete', journal,
    async runMissionTaskGraph() {
      return { status: 'completed', taskStates: {
        'build-search': {
          status: 'completed', result: {},
          resultDigest: 'b'.repeat(64),
          verification: { status: 'passed', evaluatorDigest: 'c'.repeat(64) }
        }
      } };
    }
  };
  const bridge = createCommanderMissionBridge({
    coordinator, runtime, registry, bindings,
    authorizeTask: async () => ({ allowed: true, approved: true }),
    verifyTask: async () => ({ status: 'passed' })
  });
  const result = await bridge.executeCommitted({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'MISSION_REQUIREMENT_TASK_EVIDENCE_INCOMPLETE');
  assert.equal(mission.state, 'executing');
  assert.equal(journal.entries.filter(entry => entry.kind === 'evidence').length, 0);
});

test('Commander blocks requirement-bearing completion when the durable evidence journal is unavailable', async () => {
  const intent = 'Build a web app with a searchable project list.';
  const contractBody = {
    schema: 'nyaninja/requirement-contract/v1', intent,
    objectives: [{ id: 'search-projects', sourceText: 'searchable project list', outcome: 'Search filters the list', importance: 0.9 }],
    sourceDigest: createHash('sha256').update(intent).digest('hex')
  };
  const requirementContract = {
    ...contractBody,
    digest: createHash('sha256').update(JSON.stringify(contractBody)).digest('hex')
  };
  const plan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', projectId: 'project-1', missionId: 'mission-1',
      maxParallelism: 1,
      tasks: [{ id: 'build-search', goal: 'Build searchable project list', requirementIds: ['search-projects'],
        capability: { id: 'research', version: '1' }, risk: 'read', permissions: ['web.read'],
        dependsOn: [], context: { toolArguments: { query: 'build' } }, resultSchema: 'nyaninja/task-result/v1' }]
    }, capabilityProfiles: profiles
  });
  let mission = { projectId: 'project-1', missionId: 'mission-1', state: 'planned',
    compiledPlan: plan, planDigest: plan.planDigest, requirementContract };
  const coordinator = {
    async getMission() { return structuredClone(mission); },
    async appendMissionEvent(event) {
      if (event.type === 'mission.execution_started') mission.state = 'executing';
      if (event.type === 'mission.verification_started') mission.state = 'verifying';
      if (event.type === 'mission.completed') mission.state = 'completed';
      return { created: true, mission: structuredClone(mission) };
    }
  };
  const runtime = {
    runId: 'run-no-journal',
    async runMissionTaskGraph() {
      return { status: 'completed', taskStates: {
        'build-search': {
          status: 'completed', result: { artifactDigest: 'a'.repeat(64) },
          resultDigest: 'b'.repeat(64),
          verification: { status: 'passed', evaluatorDigest: 'c'.repeat(64) }
        }
      } };
    }
  };
  const bridge = createCommanderMissionBridge({
    coordinator, runtime, registry, bindings,
    authorizeTask: async () => ({ allowed: true, approved: true }),
    verifyTask: async () => ({ status: 'passed' })
  });
  const result = await bridge.executeCommitted({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'MISSION_REQUIREMENT_EVIDENCE_CONTEXT_UNAVAILABLE');
  assert.equal(mission.state, 'executing');
});


test('Commander-to-journal integration verifies an owner requirement only after independent artifact-bound proof', async () => {
  const intent = 'Build a web app with a searchable project list.';
  const sourceDigest = createHash('sha256').update(intent).digest('hex');
  const contractBody = {
    schema: 'nyaninja/requirement-contract/v1',
    intent,
    objectives: [{
      id: 'search-projects',
      sourceText: 'searchable project list',
      outcome: 'A user can filter the project list by a search query.',
      importance: 0.9
    }],
    sourceDigest
  };
  const requirementContract = {
    ...contractBody,
    digest: createHash('sha256').update(JSON.stringify(contractBody)).digest('hex')
  };
  const projectId = 'project-1';
  const missionId = 'mission-proof-integration';
  const runId = 'run-proof-integration';
  const planInput = {
    schema: 'nyaninja/mission-plan/v1',
    projectId,
    missionId,
    maxParallelism: 1,
    tasks: [{
      id: 'build-search',
      goal: 'Build and verify the searchable project list.',
      requirementIds: ['search-projects'],
      capability: { id: 'research', version: '1.0.0' },
      risk: 'read',
      permissions: ['web.read'],
      dependsOn: [],
      context: { toolArguments: { query: 'searchable project list' } },
      resultSchema: 'nyaninja/task-result/v1'
    }]
  };
  const tools = new ToolRegistry();
  tools.register({
    name: 'read_probe', version: '1.0.0', description: 'Task executor',
    risk: 'read', capabilities: ['web.read'], effects: ['network.read'],
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'], additionalProperties: false
    },
    execute: async ({ query }) => ({ inspected: query })
  });
  tools.register({
    name: 'verify_probe', version: '2.0.0', description: 'Independent artifact verifier',
    risk: 'read', capabilities: ['mission.verify'], effects: ['verification.read'],
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'object' }, result: { type: 'object' },
        resultDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        missionId: { type: 'string' }, projectId: { type: 'string' }, planDigest: { type: 'string' }
      },
      required: ['task','result','resultDigest','missionId','projectId','planDigest'],
      additionalProperties: false
    },
    outputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['passed','failed','not_run'] },
        resultDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        verifier: { type: 'string' }
      },
      required: ['status','resultDigest','verifier'],
      additionalProperties: false
    },
    execute: async input => ({
      status: 'passed', resultDigest: input.resultDigest, verifier: 'verify_probe@2.0.0'
    })
  });
  const executionBindings = [{
    capabilityId: 'research', capabilityVersion: '1.0.0',
    toolName: 'read_probe', toolVersion: '1.0.0',
    permissions: ['web.read'], toolCapabilities: ['web.read']
  }];
  const verifier = createRegistryMissionVerifier({
    registry: tools,
    executionBindings,
    verifierBindings: [{
      capabilityId: 'research', capabilityVersion: '1.0.0',
      toolName: 'verify_probe', toolVersion: '2.0.0',
      toolCapabilities: ['mission.verify']
    }]
  });

  const journalRows = new Map();
  const journalStore = {
    async append(key, value) {
      if (journalRows.has(key)) throw new Error('JOURNAL_APPEND_ONLY');
      journalRows.set(key, structuredClone(value));
    },
    async list(prefix) {
      return [...journalRows.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([, value]) => structuredClone(value));
    }
  };
  const journal = new RunJournal({ runId, store: journalStore, projectId, missionId });
  const taskStates = {};
  const missionEvents = [{
    type: 'mission.agent_run_started',
    payload: { runId }
  }];
  let mission = {
    projectId, missionId, state: 'accepted',
    requirementContract, compiledPlan: null, planDigest: null
  };
  const capabilityProfiles = [{
    id: 'research', version: '1.0.0',
    permissions: ['web.read'], maxRisk: 'read'
  }];
  const coordinator = {
    async getMission() { return structuredClone(mission); },
    async getMissionTaskStates() { return structuredClone(taskStates); },
    async listMissionEvents() { return structuredClone(missionEvents); },
    async listJournalEntries({ prefix }) { return journalStore.list(prefix); },
    async appendMissionEvent(command) {
      const event = structuredClone(command);
      missionEvents.push(event);
      if (command.type === 'mission.plan_committed') {
        mission.compiledPlan = compileMissionPlan({
          plan: command.payload.plan, capabilityProfiles
        });
        mission.planDigest = mission.compiledPlan.planDigest;
        mission.state = 'planned';
      } else if (command.type === 'mission.execution_started') {
        mission.state = 'executing';
      } else if (command.type === 'mission.verification_started') {
        mission.state = 'verifying';
      } else if (command.type === 'mission.completed') {
        mission.state = 'completed';
      }
      return { created: true, event, mission: structuredClone(mission) };
    }
  };

  const committed = await commitCommanderMissionPlan({
    coordinator, projectId, missionId, plan: planInput, runId
  });
  assert.equal(committed.state, 'planned');
  assert.match(committed.planDigest, /^[a-f0-9]{64}$/);

  const runtime = {
    runId, journal,
    async runMissionTaskGraph({ compiledPlan, authorizeTask, verifyTask, onEvent }) {
      const task = compiledPlan.tasks[0];
      await onEvent({ type: 'mission.task_started', taskId: task.id });
      const authorization = await authorizeTask({
        task, projectId, missionId, planDigest: compiledPlan.planDigest
      });
      assert.equal(authorization.allowed, true);
      const result = {
        ...(await tools.get('read_probe').execute(task.context.toolArguments)),
        artifactDigest: createHash('sha256').update('built-web-app-artifact').digest('hex')
      };
      const resultDigest = createHash('sha256').update(canonicalJson(result)).digest('hex');
      const verification = await verifyTask({
        task, result, resultDigest, projectId, missionId,
        planDigest: compiledPlan.planDigest
      });
      assert.equal(verification.status, 'passed');
      assert.match(verification.evaluatorDigest, /^[a-f0-9]{64}$/);
      taskStates[task.id] = {
        status: 'completed', result, resultDigest,
        verification: {
          status: verification.status,
          evaluatorDigest: verification.evaluatorDigest
        }
      };
      await onEvent({
        type: 'mission.task_completed', taskId: task.id,
        resultDigest, verification: 'passed'
      });
      return { status: 'completed', taskStates: structuredClone(taskStates) };
    }
  };
  const bridge = createCommanderMissionBridge({
    coordinator, runtime, registry: tools, bindings: executionBindings,
    authorizeTask: async () => ({ allowed: true, approved: true }),
    verifyTask: verifier
  });
  const execution = await bridge.executeCommitted({ projectId, missionId });
  assert.equal(execution.status, 'completed');
  assert.equal(execution.requirementEvidenceRecorded, 1);
  assert.equal(mission.state, 'completed');

  const projection = await readMissionRequirementControl({
    coordinator, projectId, missionId
  });
  assert.equal(projection.status, 'evaluated');
  assert.equal(projection.journalIntegrity, 'verified');
  assert.equal(projection.requirements[0].status, 'verified');
  assert.equal(projection.requirements[0].evidenceRefs.length, 1);
  assert.equal(projection.recommendation, 'no_requirement_work_remaining');
  assert.deepEqual(projection.nextTaskIds, []);
});

test('Commander rejects a committed bot task when its assigned profile changed under the same version', async () => {
  const botProfiles = [{
    id: 'researcher', version: '1.0.0', role: 'Research specialist',
    description: 'Collects source-bound facts.', mode: 'mission_worker',
    maxRisk: 'read', capabilities: [{ id: 'research', version: '1' }],
    permissions: ['web.read'], workspaceScope: 'none'
  }];
  const workerPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', projectId: 'project-1', missionId: 'mission-1',
      maxParallelism: 1,
      tasks: [{
        ...compiledPlan.tasks[0],
        worker: { id: 'researcher', version: '1.0.0' }
      }]
    },
    capabilityProfiles: profiles, botProfiles
  });
  const committedDigest = botProfileAssignmentsDigest(botProfiles, [{ id: 'researcher', version: '1.0.0' }]);
  const changedProfiles = [{ ...botProfiles[0], description: 'Changed without a version bump.' }];
  const capabilityDigest = 'c'.repeat(64);
  const executionBindingDigest = 'd'.repeat(64);
  const f = fixture({ plan: workerPlan, botProfileDigest: committedDigest, capabilityProfileDigest: capabilityDigest, missionExecutionBindingDigest: executionBindingDigest,
    currentProfileDigests: {
      capabilityProfileDigest: capabilityDigest,
      missionExecutionBindingDigest: executionBindingDigest,
      botProfileDigest: botProfileAssignmentsDigest(changedProfiles, [{ id: 'researcher', version: '1.0.0' }])
    }
  });
  const bridge = createCommanderMissionBridge({ ...f, registry, bindings, ...adapters });
  const result = await bridge.executeCommitted({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'COMMANDER_BOT_PROFILE_CONFIG_CHANGED');
  assert.equal(f.calls.length, 0);
  assert.equal(f.events.length, 0);
});

test('Commander executes a bot task when the exact committed profile snapshot is still present', async () => {
  const botProfiles = [{
    id: 'researcher', version: '1.0.0', role: 'Research specialist',
    description: 'Collects source-bound facts.', mode: 'mission_worker',
    maxRisk: 'read', capabilities: [{ id: 'research', version: '1' }],
    permissions: ['web.read'], workspaceScope: 'none'
  }];
  const workerPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', projectId: 'project-1', missionId: 'mission-1',
      maxParallelism: 1,
      tasks: [{
        ...compiledPlan.tasks[0],
        worker: { id: 'researcher', version: '1.0.0' }
      }]
    },
    capabilityProfiles: profiles, botProfiles
  });
  const committedDigest = botProfileAssignmentsDigest(botProfiles, [{ id: 'researcher', version: '1.0.0' }]);
  const capabilityDigest = 'c'.repeat(64);
  const executionBindingDigest = 'd'.repeat(64);
  const f = fixture({ plan: workerPlan, botProfileDigest: committedDigest, capabilityProfileDigest: capabilityDigest, missionExecutionBindingDigest: executionBindingDigest,
    currentProfileDigests: { capabilityProfileDigest: capabilityDigest, missionExecutionBindingDigest: executionBindingDigest, botProfileDigest: committedDigest }
  });
  const bridge = createCommanderMissionBridge({ ...f, registry, bindings, ...adapters });
  const result = await bridge.executeCommitted({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'completed');
  assert.equal(f.calls.length, 1);
});

test('Commander refuses bot execution when the trusted executor or verifier binding changed', async () => {
  const botProfiles = [{
    id: 'researcher', version: '1.0.0', role: 'Research specialist',
    description: 'Collects source-bound facts.', mode: 'mission_worker',
    maxRisk: 'read', capabilities: [{ id: 'research', version: '1' }],
    permissions: ['web.read'], workspaceScope: 'none'
  }];
  const workerPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', projectId: 'project-1', missionId: 'mission-1',
      maxParallelism: 1,
      tasks: [{ ...compiledPlan.tasks[0], worker: { id: 'researcher', version: '1.0.0' } }]
    },
    capabilityProfiles: profiles, botProfiles
  });
  const botDigest = botProfileAssignmentsDigest(botProfiles, [{ id: 'researcher', version: '1.0.0' }]);
  const capabilityDigest = 'c'.repeat(64);
  const committedBindingDigest = 'd'.repeat(64);
  const f = fixture({
    plan: workerPlan, botProfileDigest: botDigest,
    capabilityProfileDigest: capabilityDigest,
    missionExecutionBindingDigest: committedBindingDigest,
    currentProfileDigests: {
      botProfileDigest: botDigest, capabilityProfileDigest: capabilityDigest,
      missionExecutionBindingDigest: 'e'.repeat(64)
    }
  });
  const bridge = createCommanderMissionBridge({ ...f, registry, bindings, ...adapters });
  const result = await bridge.executeCommitted({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'COMMANDER_EXECUTION_BINDINGS_CHANGED');
  assert.equal(f.calls.length, 0);
});

 },
        missionId: { type: 'string' }, projectId: { type: 'string' }, planDigest: { type: 'string' }
      },
      required: ['task', 'result', 'resultDigest', 'missionId', 'projectId', 'planDigest'],
      additionalProperties: false
    },
    execute: async (input, context) => {
      contexts.push(context);
      return { status: 'passed', resultDigest: input.resultDigest };
    }
  });
  const verify = createRegistryMissionVerifier({
    registry: tools,
    executionBindings: bindings,
    verifierBindings: [{
      capabilityId: 'research', capabilityVersion: '1',
      toolName: 'verify_probe', toolVersion: '2.0.0', toolCapabilities: ['mission.verify']
    }]
  });
  const common = {
    result: { answer: 'same output' }, resultDigest: 'c'.repeat(64),
    missionId: 'mission-1', projectId: 'project-1', planDigest: compiledPlan.planDigest
  };
  const taskA = compiledPlan.tasks[0];
  const taskB = { ...taskA, id: 'inspect-second' };
  await verify({ ...common, task: taskA });
  await verify({ ...common, task: taskB });
  await verify({ ...common, task: taskA });
  assert.equal(contexts.length, 3);
  assert.notEqual(contexts[0].idempotencyKey, contexts[1].idempotencyKey,
    'identical result bytes from different tasks must not share a verifier idempotency key');
  assert.equal(contexts[0].idempotencyKey, contexts[2].idempotencyKey,
    'retrying the same task and exact result must remain idempotent');
  assert.match(contexts[0].idempotencyKey, /^verify_[a-f0-9]{40}$/);
});

test('mission verifier fails closed when configured to reuse the task executor', async () => {
  const verify = createRegistryMissionVerifier({
    registry,
    executionBindings: bindings,
    verifierBindings: [{
      capabilityId: 'research', capabilityVersion: '1',
      toolName: 'read_probe', toolVersion: '1.0.0', toolCapabilities: ['web.read']
    }]
  });
  const result = await verify({
    task: compiledPlan.tasks[0], result: { answer: 'status' },
    resultDigest: 'b'.repeat(64), missionId: 'mission-1',
    projectId: 'project-1', planDigest: compiledPlan.planDigest
  });
  assert.equal(result.status, 'not_run');
  assert.equal(result.reason, 'MISSION_VERIFIER_NOT_INDEPENDENT');
});



test('Commander persists bounded task transitions into the canonical Mission event stream', async () => {
  const f = fixture();
  const runtime = {
    async runMissionTaskGraph({ onEvent }) {
      await onEvent({
        type: 'mission.task_started', taskId: 'inspect', claimId: 'claim-commander-1',
        missionId: 'mission-1', projectId: 'project-1', planDigest: compiledPlan.planDigest
      });
      await onEvent({
        type: 'mission.task_completed', taskId: 'inspect', claimId: 'claim-commander-1',
        resultDigest: 'a'.repeat(64), verification: 'passed',
        missionId: 'mission-1', projectId: 'project-1', planDigest: compiledPlan.planDigest
      });
      return { status: 'completed' };
    }
  };
  const bridge = createCommanderMissionBridge({ ...f, runtime, registry, bindings, ...adapters });
  const result = await bridge.executeCommitted({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'completed');
  const activity = f.events.filter(event => event.type === 'mission.task_activity');
  assert.equal(activity.length, 2);
  assert.deepEqual(activity.map(event => event.payload.activity), ['task_started', 'task_completed']);
  assert.equal(activity[0].payload.planDigest, compiledPlan.planDigest);
  assert.equal(activity[1].payload.resultDigest, 'a'.repeat(64));
  assert.equal(activity[1].payload.verificationStatus, 'passed');
  assert.ok(activity.every(event => event.idempotencyKey.startsWith('mission-task:')));
  assert.ok(activity.every(event => event.idempotencyKey.length <= 160));
  assert.ok(activity.every(event => !Object.hasOwn(event.payload, 'result')));
});


test('Commander blocks completion when a mapped requirement task has no artifact-bound evidence', async () => {
  const intent = 'Build a web app with a searchable project list.';
  const contractBody = {
    schema: 'nyaninja/requirement-contract/v1', intent,
    objectives: [{ id: 'search-projects', sourceText: 'searchable project list', outcome: 'Search filters the list', importance: 0.9 }],
    sourceDigest: createHash('sha256').update(intent).digest('hex')
  };
  const requirementContract = {
    ...contractBody,
    digest: createHash('sha256').update(JSON.stringify(contractBody)).digest('hex')
  };
  const plan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', projectId: 'project-1', missionId: 'mission-1',
      maxParallelism: 1,
      tasks: [{ id: 'build-search', goal: 'Build searchable project list', requirementIds: ['search-projects'],
        capability: { id: 'research', version: '1' }, risk: 'read', permissions: ['web.read'],
        dependsOn: [], context: { toolArguments: { query: 'build' } }, resultSchema: 'nyaninja/task-result/v1' }]
    }, capabilityProfiles: profiles
  });
  const journal = new RunJournal({ runId: 'run-incomplete', projectId: 'project-1', missionId: 'mission-1' });
  let mission = { projectId: 'project-1', missionId: 'mission-1', state: 'planned',
    compiledPlan: plan, planDigest: plan.planDigest, requirementContract };
  const coordinator = {
    async getMission() { return structuredClone(mission); },
    async appendMissionEvent(event) {
      if (event.type === 'mission.execution_started') mission.state = 'executing';
      if (event.type === 'mission.verification_started') mission.state = 'verifying';
      if (event.type === 'mission.completed') mission.state = 'completed';
      return { created: true, mission: structuredClone(mission) };
    }
  };
  const runtime = {
    runId: 'run-incomplete', journal,
    async runMissionTaskGraph() {
      return { status: 'completed', taskStates: {
        'build-search': {
          status: 'completed', result: {},
          resultDigest: 'b'.repeat(64),
          verification: { status: 'passed', evaluatorDigest: 'c'.repeat(64) }
        }
      } };
    }
  };
  const bridge = createCommanderMissionBridge({
    coordinator, runtime, registry, bindings,
    authorizeTask: async () => ({ allowed: true, approved: true }),
    verifyTask: async () => ({ status: 'passed' })
  });
  const result = await bridge.executeCommitted({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'MISSION_REQUIREMENT_TASK_EVIDENCE_INCOMPLETE');
  assert.equal(mission.state, 'executing');
  assert.equal(journal.entries.filter(entry => entry.kind === 'evidence').length, 0);
});

test('Commander blocks requirement-bearing completion when the durable evidence journal is unavailable', async () => {
  const intent = 'Build a web app with a searchable project list.';
  const contractBody = {
    schema: 'nyaninja/requirement-contract/v1', intent,
    objectives: [{ id: 'search-projects', sourceText: 'searchable project list', outcome: 'Search filters the list', importance: 0.9 }],
    sourceDigest: createHash('sha256').update(intent).digest('hex')
  };
  const requirementContract = {
    ...contractBody,
    digest: createHash('sha256').update(JSON.stringify(contractBody)).digest('hex')
  };
  const plan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', projectId: 'project-1', missionId: 'mission-1',
      maxParallelism: 1,
      tasks: [{ id: 'build-search', goal: 'Build searchable project list', requirementIds: ['search-projects'],
        capability: { id: 'research', version: '1' }, risk: 'read', permissions: ['web.read'],
        dependsOn: [], context: { toolArguments: { query: 'build' } }, resultSchema: 'nyaninja/task-result/v1' }]
    }, capabilityProfiles: profiles
  });
  let mission = { projectId: 'project-1', missionId: 'mission-1', state: 'planned',
    compiledPlan: plan, planDigest: plan.planDigest, requirementContract };
  const coordinator = {
    async getMission() { return structuredClone(mission); },
    async appendMissionEvent(event) {
      if (event.type === 'mission.execution_started') mission.state = 'executing';
      if (event.type === 'mission.verification_started') mission.state = 'verifying';
      if (event.type === 'mission.completed') mission.state = 'completed';
      return { created: true, mission: structuredClone(mission) };
    }
  };
  const runtime = {
    runId: 'run-no-journal',
    async runMissionTaskGraph() {
      return { status: 'completed', taskStates: {
        'build-search': {
          status: 'completed', result: { artifactDigest: 'a'.repeat(64) },
          resultDigest: 'b'.repeat(64),
          verification: { status: 'passed', evaluatorDigest: 'c'.repeat(64) }
        }
      } };
    }
  };
  const bridge = createCommanderMissionBridge({
    coordinator, runtime, registry, bindings,
    authorizeTask: async () => ({ allowed: true, approved: true }),
    verifyTask: async () => ({ status: 'passed' })
  });
  const result = await bridge.executeCommitted({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'MISSION_REQUIREMENT_EVIDENCE_CONTEXT_UNAVAILABLE');
  assert.equal(mission.state, 'executing');
});


test('Commander-to-journal integration verifies an owner requirement only after independent artifact-bound proof', async () => {
  const intent = 'Build a web app with a searchable project list.';
  const sourceDigest = createHash('sha256').update(intent).digest('hex');
  const contractBody = {
    schema: 'nyaninja/requirement-contract/v1',
    intent,
    objectives: [{
      id: 'search-projects',
      sourceText: 'searchable project list',
      outcome: 'A user can filter the project list by a search query.',
      importance: 0.9
    }],
    sourceDigest
  };
  const requirementContract = {
    ...contractBody,
    digest: createHash('sha256').update(JSON.stringify(contractBody)).digest('hex')
  };
  const projectId = 'project-1';
  const missionId = 'mission-proof-integration';
  const runId = 'run-proof-integration';
  const planInput = {
    schema: 'nyaninja/mission-plan/v1',
    projectId,
    missionId,
    maxParallelism: 1,
    tasks: [{
      id: 'build-search',
      goal: 'Build and verify the searchable project list.',
      requirementIds: ['search-projects'],
      capability: { id: 'research', version: '1.0.0' },
      risk: 'read',
      permissions: ['web.read'],
      dependsOn: [],
      context: { toolArguments: { query: 'searchable project list' } },
      resultSchema: 'nyaninja/task-result/v1'
    }]
  };
  const tools = new ToolRegistry();
  tools.register({
    name: 'read_probe', version: '1.0.0', description: 'Task executor',
    risk: 'read', capabilities: ['web.read'], effects: ['network.read'],
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'], additionalProperties: false
    },
    execute: async ({ query }) => ({ inspected: query })
  });
  tools.register({
    name: 'verify_probe', version: '2.0.0', description: 'Independent artifact verifier',
    risk: 'read', capabilities: ['mission.verify'], effects: ['verification.read'],
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'object' }, result: { type: 'object' },
        resultDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        missionId: { type: 'string' }, projectId: { type: 'string' }, planDigest: { type: 'string' }
      },
      required: ['task','result','resultDigest','missionId','projectId','planDigest'],
      additionalProperties: false
    },
    outputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['passed','failed','not_run'] },
        resultDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        verifier: { type: 'string' }
      },
      required: ['status','resultDigest','verifier'],
      additionalProperties: false
    },
    execute: async input => ({
      status: 'passed', resultDigest: input.resultDigest, verifier: 'verify_probe@2.0.0'
    })
  });
  const executionBindings = [{
    capabilityId: 'research', capabilityVersion: '1.0.0',
    toolName: 'read_probe', toolVersion: '1.0.0',
    permissions: ['web.read'], toolCapabilities: ['web.read']
  }];
  const verifier = createRegistryMissionVerifier({
    registry: tools,
    executionBindings,
    verifierBindings: [{
      capabilityId: 'research', capabilityVersion: '1.0.0',
      toolName: 'verify_probe', toolVersion: '2.0.0',
      toolCapabilities: ['mission.verify']
    }]
  });

  const journalRows = new Map();
  const journalStore = {
    async append(key, value) {
      if (journalRows.has(key)) throw new Error('JOURNAL_APPEND_ONLY');
      journalRows.set(key, structuredClone(value));
    },
    async list(prefix) {
      return [...journalRows.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([, value]) => structuredClone(value));
    }
  };
  const journal = new RunJournal({ runId, store: journalStore, projectId, missionId });
  const taskStates = {};
  const missionEvents = [{
    type: 'mission.agent_run_started',
    payload: { runId }
  }];
  let mission = {
    projectId, missionId, state: 'accepted',
    requirementContract, compiledPlan: null, planDigest: null
  };
  const capabilityProfiles = [{
    id: 'research', version: '1.0.0',
    permissions: ['web.read'], maxRisk: 'read'
  }];
  const coordinator = {
    async getMission() { return structuredClone(mission); },
    async getMissionTaskStates() { return structuredClone(taskStates); },
    async listMissionEvents() { return structuredClone(missionEvents); },
    async listJournalEntries({ prefix }) { return journalStore.list(prefix); },
    async appendMissionEvent(command) {
      const event = structuredClone(command);
      missionEvents.push(event);
      if (command.type === 'mission.plan_committed') {
        mission.compiledPlan = compileMissionPlan({
          plan: command.payload.plan, capabilityProfiles
        });
        mission.planDigest = mission.compiledPlan.planDigest;
        mission.state = 'planned';
      } else if (command.type === 'mission.execution_started') {
        mission.state = 'executing';
      } else if (command.type === 'mission.verification_started') {
        mission.state = 'verifying';
      } else if (command.type === 'mission.completed') {
        mission.state = 'completed';
      }
      return { created: true, event, mission: structuredClone(mission) };
    }
  };

  const committed = await commitCommanderMissionPlan({
    coordinator, projectId, missionId, plan: planInput, runId
  });
  assert.equal(committed.state, 'planned');
  assert.match(committed.planDigest, /^[a-f0-9]{64}$/);

  const runtime = {
    runId, journal,
    async runMissionTaskGraph({ compiledPlan, authorizeTask, verifyTask, onEvent }) {
      const task = compiledPlan.tasks[0];
      await onEvent({ type: 'mission.task_started', taskId: task.id });
      const authorization = await authorizeTask({
        task, projectId, missionId, planDigest: compiledPlan.planDigest
      });
      assert.equal(authorization.allowed, true);
      const result = {
        ...(await tools.get('read_probe').execute(task.context.toolArguments)),
        artifactDigest: createHash('sha256').update('built-web-app-artifact').digest('hex')
      };
      const resultDigest = createHash('sha256').update(canonicalJson(result)).digest('hex');
      const verification = await verifyTask({
        task, result, resultDigest, projectId, missionId,
        planDigest: compiledPlan.planDigest
      });
      assert.equal(verification.status, 'passed');
      assert.match(verification.evaluatorDigest, /^[a-f0-9]{64}$/);
      taskStates[task.id] = {
        status: 'completed', result, resultDigest,
        verification: {
          status: verification.status,
          evaluatorDigest: verification.evaluatorDigest
        }
      };
      await onEvent({
        type: 'mission.task_completed', taskId: task.id,
        resultDigest, verification: 'passed'
      });
      return { status: 'completed', taskStates: structuredClone(taskStates) };
    }
  };
  const bridge = createCommanderMissionBridge({
    coordinator, runtime, registry: tools, bindings: executionBindings,
    authorizeTask: async () => ({ allowed: true, approved: true }),
    verifyTask: verifier
  });
  const execution = await bridge.executeCommitted({ projectId, missionId });
  assert.equal(execution.status, 'completed');
  assert.equal(execution.requirementEvidenceRecorded, 1);
  assert.equal(mission.state, 'completed');

  const projection = await readMissionRequirementControl({
    coordinator, projectId, missionId
  });
  assert.equal(projection.status, 'evaluated');
  assert.equal(projection.journalIntegrity, 'verified');
  assert.equal(projection.requirements[0].status, 'verified');
  assert.equal(projection.requirements[0].evidenceRefs.length, 1);
  assert.equal(projection.recommendation, 'no_requirement_work_remaining');
  assert.deepEqual(projection.nextTaskIds, []);
});

test('Commander rejects a committed bot task when its assigned profile changed under the same version', async () => {
  const botProfiles = [{
    id: 'researcher', version: '1.0.0', role: 'Research specialist',
    description: 'Collects source-bound facts.', mode: 'mission_worker',
    maxRisk: 'read', capabilities: [{ id: 'research', version: '1' }],
    permissions: ['web.read'], workspaceScope: 'none'
  }];
  const workerPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', projectId: 'project-1', missionId: 'mission-1',
      maxParallelism: 1,
      tasks: [{
        ...compiledPlan.tasks[0],
        worker: { id: 'researcher', version: '1.0.0' }
      }]
    },
    capabilityProfiles: profiles, botProfiles
  });
  const committedDigest = botProfileAssignmentsDigest(botProfiles, [{ id: 'researcher', version: '1.0.0' }]);
  const changedProfiles = [{ ...botProfiles[0], description: 'Changed without a version bump.' }];
  const capabilityDigest = 'c'.repeat(64);
  const executionBindingDigest = 'd'.repeat(64);
  const f = fixture({ plan: workerPlan, botProfileDigest: committedDigest, capabilityProfileDigest: capabilityDigest, missionExecutionBindingDigest: executionBindingDigest,
    currentProfileDigests: {
      capabilityProfileDigest: capabilityDigest,
      missionExecutionBindingDigest: executionBindingDigest,
      botProfileDigest: botProfileAssignmentsDigest(changedProfiles, [{ id: 'researcher', version: '1.0.0' }])
    }
  });
  const bridge = createCommanderMissionBridge({ ...f, registry, bindings, ...adapters });
  const result = await bridge.executeCommitted({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'COMMANDER_BOT_PROFILE_CONFIG_CHANGED');
  assert.equal(f.calls.length, 0);
  assert.equal(f.events.length, 0);
});

test('Commander executes a bot task when the exact committed profile snapshot is still present', async () => {
  const botProfiles = [{
    id: 'researcher', version: '1.0.0', role: 'Research specialist',
    description: 'Collects source-bound facts.', mode: 'mission_worker',
    maxRisk: 'read', capabilities: [{ id: 'research', version: '1' }],
    permissions: ['web.read'], workspaceScope: 'none'
  }];
  const workerPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', projectId: 'project-1', missionId: 'mission-1',
      maxParallelism: 1,
      tasks: [{
        ...compiledPlan.tasks[0],
        worker: { id: 'researcher', version: '1.0.0' }
      }]
    },
    capabilityProfiles: profiles, botProfiles
  });
  const committedDigest = botProfileAssignmentsDigest(botProfiles, [{ id: 'researcher', version: '1.0.0' }]);
  const capabilityDigest = 'c'.repeat(64);
  const executionBindingDigest = 'd'.repeat(64);
  const f = fixture({ plan: workerPlan, botProfileDigest: committedDigest, capabilityProfileDigest: capabilityDigest, missionExecutionBindingDigest: executionBindingDigest,
    currentProfileDigests: { capabilityProfileDigest: capabilityDigest, missionExecutionBindingDigest: executionBindingDigest, botProfileDigest: committedDigest }
  });
  const bridge = createCommanderMissionBridge({ ...f, registry, bindings, ...adapters });
  const result = await bridge.executeCommitted({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'completed');
  assert.equal(f.calls.length, 1);
});

test('Commander refuses bot execution when the trusted executor or verifier binding changed', async () => {
  const botProfiles = [{
    id: 'researcher', version: '1.0.0', role: 'Research specialist',
    description: 'Collects source-bound facts.', mode: 'mission_worker',
    maxRisk: 'read', capabilities: [{ id: 'research', version: '1' }],
    permissions: ['web.read'], workspaceScope: 'none'
  }];
  const workerPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', projectId: 'project-1', missionId: 'mission-1',
      maxParallelism: 1,
      tasks: [{ ...compiledPlan.tasks[0], worker: { id: 'researcher', version: '1.0.0' } }]
    },
    capabilityProfiles: profiles, botProfiles
  });
  const botDigest = botProfileAssignmentsDigest(botProfiles, [{ id: 'researcher', version: '1.0.0' }]);
  const capabilityDigest = 'c'.repeat(64);
  const committedBindingDigest = 'd'.repeat(64);
  const f = fixture({
    plan: workerPlan, botProfileDigest: botDigest,
    capabilityProfileDigest: capabilityDigest,
    missionExecutionBindingDigest: committedBindingDigest,
    currentProfileDigests: {
      botProfileDigest: botDigest, capabilityProfileDigest: capabilityDigest,
      missionExecutionBindingDigest: 'e'.repeat(64)
    }
  });
  const bridge = createCommanderMissionBridge({ ...f, registry, bindings, ...adapters });
  const result = await bridge.executeCommitted({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'COMMANDER_EXECUTION_BINDINGS_CHANGED');
  assert.equal(f.calls.length, 0);
});

