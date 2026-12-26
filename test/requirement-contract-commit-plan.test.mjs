import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';
import './support/cloudflare-stubs.mjs';
import { projectStorage } from './support/project-storage.mjs';
import {
  deriveOwnerRequirementContract,
  normalizePlanCapabilities,
  populateOmittedRequirementIds
} from '../src/runner/mission-requirement-plan.mjs';
import { LABORATORY_MISSION_CAPABILITY_PROFILES } from '../src/runner/mission-laboratory-bindings.mjs';
import { PRODUCTION_MISSION_CAPABILITY_PROFILES } from '../src/runner/mission-production-bindings.mjs';

const { RepairCoordinator } = await import('../src/runner/repair-coordinator.mjs');

const projectAccessKey = 'b'.repeat(64);
const projectId = 'c'.repeat(32);
const operatorToken = 'operator-secret-' + 'o'.repeat(40);
let chatIpSeq = 140;
const capabilityProfiles = [
  ...PRODUCTION_MISSION_CAPABILITY_PROFILES,
  ...LABORATORY_MISSION_CAPABILITY_PROFILES
];

function sse(output) {
  return new Response('data: ' + JSON.stringify({
    type: 'response.completed',
    response: { model: 'grok-4.7', output }
  }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
}

function answer(text) {
  return sse([{ type: 'message', content: [{ type: 'output_text', text }] }]);
}

function call(name, args, id = 'call-1') {
  return sse([{ type: 'function_call', name, arguments: JSON.stringify(args), call_id: id }]);
}

function calls(items) {
  return sse(items.map((item, index) => ({
    type: 'function_call',
    name: item.name,
    arguments: JSON.stringify(item.args),
    call_id: item.id ?? ('call-' + index)
  })));
}

function parseStream(stream) {
  const events = [...stream.matchAll(/^event: (.+)\ndata: (.+)$/gm)].map(([, event, data]) => ({
    event, data: JSON.parse(data)
  }));
  return {
    done: events.find(item => item.event === 'done')?.data ?? null,
    events
  };
}

async function harness({ files = [] } = {}) {
  const storage = projectStorage();
  storage.setAlarm = async () => {};
  storage.getAlarm = async () => null;
  storage.deleteAlarm = async () => {};
  const coordinator = new RepairCoordinator({ storage }, {
    RUNNER_RECEIPT_SIGNING_KEY: Buffer.alloc(32, 7).toString('base64')
  });
  for (const file of files) {
    await coordinator.writeWorkspaceFile({
      path: file.path, content: file.content, mode: 'create', expectedSha256: null
    });
  }
  const env = {
    OPERATOR_API_TOKEN: operatorToken,
    XAI_API_KEY: 'xai-test-secret',
    RECEIPT_SIGNING_KEY_CONFIGURED: true,
    REPAIR_COORDINATOR: { getByName() { return coordinator; } }
  };
  return { coordinator, env };
}

async function chat(env, { missionId, message, clientMessageId } = {}) {
  chatIpSeq += 1;
  const response = await handleRepairControlRequest(new Request('https://repair.example/api/chat', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'cf-connecting-ip': '198.51.100.' + chatIpSeq,
      'x-nyaninja-project-key': projectAccessKey
    },
    body: JSON.stringify({
      clientMessageId, message, projectId, missionId, webSearch: false
    })
  }), env);
  const stream = await response.text();
  return { status: response.status, stream, ...parseStream(stream) };
}

function readPlan(missionId, extras = {}) {
  return {
    schema: 'nyaninja/mission-plan/v1',
    projectId,
    missionId,
    maxParallelism: 1,
    tasks: [{
      id: 'inspect',
      goal: 'Read the current workspace file and bind the result.',
      capability: extras.capability ?? { id: 'workspace.read', version: '1.0.0' },
      risk: 'read',
      permissions: ['workspace.read'],
      dependsOn: [],
      ...(extras.requirementIds ? { requirementIds: extras.requirementIds } : {}),
      context: { toolArguments: { path: 'src/value.mjs' } },
      resultSchema: 'nyaninja/mission-task-result/v1'
    }]
  };
}

function laboratoryPlan(missionId, capability) {
  return {
    schema: 'nyaninja/mission-plan/v1',
    projectId,
    missionId,
    maxParallelism: 1,
    tasks: [{
      id: 'lab-inspect',
      goal: 'Inspect the pinned Laboratory checkout.',
      capability,
      risk: 'read',
      permissions: ['process.execute', 'workspace.read'],
      dependsOn: [],
      context: { toolArguments: {} },
      resultSchema: 'nyaninja/mission-task-result/v1'
    }]
  };
}

test('owner requirement derivation copies sourceText from the owner request', () => {
  const goal = 'Read src/value.mjs and confirm the current file digest.';
  const contract = deriveOwnerRequirementContract(goal);
  assert.equal(contract.objectives[0].sourceText, goal);
  assert.equal(contract.intent, goal);
  assert.equal(contract.objectives[0].id, 'owner-request');
});

test('omitted requirementIds are populated and explicit mappings are preserved', () => {
  const contract = deriveOwnerRequirementContract('Read src/value.mjs and confirm the digest.');
  const omitted = populateOmittedRequirementIds(readPlan('mission-1'), contract);
  assert.deepEqual(omitted.tasks[0].requirementIds, ['owner-request']);
  const explicit = populateOmittedRequirementIds(readPlan('mission-1', { requirementIds: ['read-value'] }), contract);
  assert.deepEqual(explicit.tasks[0].requirementIds, ['read-value']);
});

test('registered string capabilities normalize and unknown values stay invalid', () => {
  const normalized = normalizePlanCapabilities(
    laboratoryPlan('mission-1', 'laboratory.inspect@1.0.0'),
    capabilityProfiles
  );
  assert.deepEqual(normalized.tasks[0].capability, { id: 'laboratory.inspect', version: '1.0.0' });
  const bare = normalizePlanCapabilities(
    laboratoryPlan('mission-1', 'laboratory.checkout'),
    capabilityProfiles
  );
  assert.deepEqual(bare.tasks[0].capability, { id: 'laboratory.checkout', version: '1.0.0' });
  const unknown = normalizePlanCapabilities(
    laboratoryPlan('mission-1', 'laboratory.unknown'),
    capabilityProfiles
  );
  assert.equal(unknown.tasks[0].capability, 'laboratory.unknown');
});

test('mission_commit_plan without prior registration still executes committed tasks', async () => {
  const originalFetch = globalThis.fetch;
  const { env, coordinator } = await harness({ files: [{ path: 'src/value.mjs', content: 'export const value = 1;\n' }] });
  const missionId = 'mission-auto-register-commit';
  const message = 'Read src/value.mjs and confirm the current file digest with independent verification.';
  let turns = 0;
  globalThis.fetch = async () => {
    turns += 1;
    if (turns === 1) return call('mission_commit_plan', { plan: readPlan(missionId) }, 'commit-auto');
    if (turns === 2) return call('mission_execute_committed', {}, 'execute-auto');
    return answer('The committed workspace read finished.');
  };
  try {
    const result = await chat(env, { missionId, message, clientMessageId: 'auto-register-0001' });
    assert.equal(result.status, 200, result.stream.slice(0, 500));
    const execute = result.done.receipts.find(item => item.name === 'mission_execute_committed');
    assert.equal(execute?.status, 'ok');
    assert.notEqual(execute?.output?.reason, 'OWNER_REQUIREMENT_CONTRACT_NOT_REGISTERED');
    const mission = await coordinator.getMission({ projectId, missionId });
    assert.equal(mission.requirementContract.objectives[0].sourceText, message);
    assert.deepEqual(mission.compiledPlan.tasks[0].requirementIds, ['owner-request']);
    const journal = await coordinator.listJournalEntries({ prefix: 'run:' + result.done.runId + ':' });
    assert.equal(journal.some(row => row.name === 'mission.task_completed' && row.output?.verification === 'passed'), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('register then commit then execute still maps and dispatches', async () => {
  const originalFetch = globalThis.fetch;
  const { env, coordinator } = await harness({ files: [{ path: 'src/value.mjs', content: 'export const value = 1;\n' }] });
  const missionId = 'mission-register-commit-execute';
  const message = 'Read src/value.mjs and confirm the current file digest with independent verification.';
  let turns = 0;
  globalThis.fetch = async () => {
    turns += 1;
    if (turns === 1) {
      return call('project_register_requirements', {
        objectives: [{
          id: 'read-value',
          sourceText: 'src/value.mjs',
          outcome: 'The current file digest is independently verified.',
          importance: 1
        }]
      }, 'register-clean');
    }
    if (turns === 2) return call('mission_commit_plan', { plan: readPlan(missionId) }, 'commit-clean');
    if (turns === 3) return call('mission_execute_committed', {}, 'execute-clean');
    return answer('The registered requirement was mapped and executed.');
  };
  try {
    const result = await chat(env, { missionId, message, clientMessageId: 'register-commit-0001' });
    assert.equal(result.status, 200, result.stream.slice(0, 500));
    const mission = await coordinator.getMission({ projectId, missionId });
    assert.deepEqual(mission.compiledPlan.tasks[0].requirementIds, ['read-value']);
    assert.equal(result.done.outcomeVerification, 'passed');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('late requirement registration repairs a committed unmapped plan before execute', async () => {
  const originalFetch = globalThis.fetch;
  const { env, coordinator } = await harness({ files: [{ path: 'src/value.mjs', content: 'export const value = 1;\n' }] });
  const missionId = 'mission-late-requirement-repair';
  const message = 'Read src/value.mjs and confirm the current file digest with independent verification.';
  globalThis.fetch = async () => answer('The Mission is ready for a committed plan.');
  try {
    const primed = await chat(env, { missionId, message, clientMessageId: 'late-repair-prime' });
    assert.equal(primed.status, 200, primed.stream.slice(0, 400));
    await coordinator.appendMissionEvent({
      projectId, missionId, type: 'mission.plan_committed',
      actor: { kind: 'operator', id: 'studio-chat' },
      correlationId: missionId, causationId: primed.done.runId,
      idempotencyKey: 'late-unmapped-plan',
      payload: { plan: readPlan(missionId) }
    });
    const unmapped = await coordinator.getMission({ projectId, missionId });
    assert.equal(unmapped.requirementContract, null);
    assert.deepEqual(unmapped.compiledPlan.tasks[0].requirementIds, []);
    let turns = 0;
    globalThis.fetch = async () => {
      turns += 1;
      if (turns === 1) {
        return call('project_register_requirements', {
          objectives: [{
            id: 'read-value',
            sourceText: 'src/value.mjs',
            outcome: 'The current file digest is independently verified.',
            importance: 1
          }]
        }, 'register-late');
      }
      if (turns === 2) return call('mission_execute_committed', {}, 'execute-late');
      return answer('The late requirement mapping was repaired and executed.');
    };
    const result = await chat(env, {
      missionId,
      message: 'Register the owner requirements and execute the committed plan.',
      clientMessageId: 'late-repair-0001'
    });
    assert.equal(result.status, 200, result.stream.slice(0, 500));
    const mission = await coordinator.getMission({ projectId, missionId });
    assert.deepEqual(mission.compiledPlan.tasks[0].requirementIds, ['read-value']);
    const events = await coordinator.listMissionEvents({ projectId, missionId });
    assert.equal(events.some(event => event.type === 'mission.plan_requirement_mapping_attached'), true);
    assert.equal(result.done.outcomeVerification, 'passed');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('project_register_requirements persists after 256 chat activity items', async () => {
  const originalFetch = globalThis.fetch;
  const files = Array.from({ length: 270 }, (_, index) => ({
    path: 'src/item-' + String(index).padStart(3, '0') + '.mjs',
    content: 'export const value = ' + index + ';\n'
  }));
  const { env, coordinator } = await harness({ files });
  coordinator.reserveMissionModelCost = async () => ({ reserved: true, duplicate: false });
  coordinator.settleMissionModelCost = async () => ({ settled: true });
  const missionId = 'mission-requirement-activity-cap';
  const message = 'Read src/item-000.mjs and confirm the current file digest with independent verification.';
  let turns = 0;
  globalThis.fetch = async () => {
    turns += 1;
    if (turns <= 45) {
      return calls(Array.from({ length: 6 }, (_, index) => {
        const fileIndex = (turns - 1) * 6 + index;
        return {
          name: 'workspace_read_file',
          args: { path: files[fileIndex].path },
          id: 'read-' + turns + '-' + index
        };
      }));
    }
    if (turns === 46) {
      return call('project_register_requirements', {
        objectives: [{
          id: 'read-value',
          sourceText: 'src/item-000.mjs',
          outcome: 'The current file digest is independently verified.',
          importance: 1
        }]
      }, 'register-after-cap');
    }
    return answer('The owner requirement contract persisted after the activity cap.');
  };
  try {
    const result = await chat(env, { missionId, message, clientMessageId: 'activity-cap-0001' });
    assert.equal(result.status, 200, result.stream.slice(0, 500));
    const register = result.done.receipts.find(item => item.name === 'project_register_requirements');
    assert.equal(register?.status, 'ok', JSON.stringify(register));
    const mission = await coordinator.getMission({ projectId, missionId });
    assert.equal(mission.requirementContract.objectives[0].id, 'read-value');
    assert.equal((mission.lastAgentRun?.activityCount ?? 0) >= 256, true);
    const events = await coordinator.listMissionEvents({ projectId, missionId });
    assert.equal(events.some(event => event.type === 'mission.requirement_contract_registered'), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('mission_commit_plan normalizes a registered Laboratory capability string', async () => {
  const originalFetch = globalThis.fetch;
  const { env, coordinator } = await harness();
  const missionId = 'mission-capability-normalize';
  const message = 'Inspect the Laboratory checkout through a committed Mission plan.';
  let turns = 0;
  globalThis.fetch = async () => {
    turns += 1;
    if (turns === 1) {
      return call('mission_commit_plan', {
        plan: laboratoryPlan(missionId, 'laboratory.inspect@1.0.0')
      }, 'commit-lab-string');
    }
    return answer('The Laboratory capability string was normalized and committed.');
  };
  try {
    const result = await chat(env, { missionId, message, clientMessageId: 'capability-normalize-0001' });
    assert.equal(result.status, 200, result.stream.slice(0, 500));
    const mission = await coordinator.getMission({ projectId, missionId });
    assert.deepEqual(mission.compiledPlan.tasks[0].capability, { id: 'laboratory.inspect', version: '1.0.0' });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('mission_commit_plan still fails closed for an unknown capability', async () => {
  const originalFetch = globalThis.fetch;
  const { env, coordinator } = await harness();
  const missionId = 'mission-capability-invalid';
  const message = 'Commit a plan that names an unknown Laboratory capability.';
  let turns = 0;
  globalThis.fetch = async () => {
    turns += 1;
    if (turns === 1) {
      return call('mission_commit_plan', {
        plan: laboratoryPlan(missionId, 'laboratory.unknown')
      }, 'commit-lab-invalid');
    }
    return answer('The unknown capability was rejected.');
  };
  try {
    const result = await chat(env, { missionId, message, clientMessageId: 'capability-invalid-0001' });
    assert.equal(result.status, 200, result.stream.slice(0, 500));
    const commit = result.done.receipts.find(item => item.name === 'mission_commit_plan');
    assert.notEqual(commit?.status, 'ok');
    const journal = await coordinator.listJournalEntries({ prefix: 'run:' + result.done.runId + ':' });
    const failed = journal.find(row => row.name === 'mission_commit_plan' && row.status === 'failed');
    assert.match(String(failed?.output?.failureCode ?? failed?.output?.error ?? ''), /MISSION_TASK_CAPABILITY_INVALID|MISSION_CAPABILITY_VERSION_NOT_REGISTERED/);
    const mission = await coordinator.getMission({ projectId, missionId });
    assert.equal(mission.compiledPlan == null, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
