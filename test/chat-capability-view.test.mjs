import test from 'node:test';
import assert from 'node:assert/strict';
import { composeChatCapabilityView, formatChatCapabilityView, compileMissionCapabilities } from '../src/core/mission-capability-compile.mjs';
import { composeMissionIntelligence, formatMissionIntelligence } from '../src/core/closed-loop-decision.mjs';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';

const observation = {
  id: 'obs-1', kind: 'tool', name: 'computer_observe', status: 'ok',
  output: {
    schema: 'nyaninja/linux-computer-observation/v1',
    digest: 'a'.repeat(64),
    imageIdentity: 'b'.repeat(64),
    os: 'Linux',
    arch: 'x86_64',
    toolchain: [
      { name: 'node', available: true, version: 'v22.24.0' },
      { name: 'npm', available: true, version: '10.9.9' },
      { name: 'blender', available: true, version: '4.2' }
    ],
    capabilitySnapshot: {
      schema: 'nyaninja/runtime-capability-snapshot/v1',
      environmentDigest: 'c'.repeat(64),
      rendering: { blender: true },
      physics: { mujoco: false }
    }
  }
};

test('chat capability view stays compact and evidence-bound', () => {
  const view = composeChatCapabilityView({
    receipts: [observation, {
      id: 'build-1', kind: 'tool', name: 'project_build', status: 'ok',
      output: { cacheHit: true, stages: [{ id: 'install', reused: true }] }
    }],
    projectId: 'a'.repeat(32),
    missionId: 'mission-1',
    goal: 'Create an original animated 3D model'
  });
  assert.equal(view.schema, 'nyaninja/chat-capability-view/v1');
  assert.equal(view.environment.status === 'compatible' || view.environment.status === 'incomplete', true);
  assert.equal(view.environment.blender, true);
  assert.equal(view.actionReuse.cacheHit, true);
  assert.equal(view.product.status, 'not_run');
  assert.equal(view.authority.claimsSuccess, false);
  assert.match(formatChatCapabilityView(view), /CAPABILITY VIEW/);
  assert.equal(JSON.stringify(view).includes('receipts'), false);
});

test('missing computer observation keeps environment not_run', () => {
  const view = composeChatCapabilityView({ receipts: [], goal: 'Create a GLB model' });
  assert.equal(view.environment.status, 'not_run');
  assert.equal(view.requiredTools.blender, 'not_run');
});

test('mission intelligence reports a missing blender only after observation', () => {
  const missing = {
    ...observation,
    output: {
      ...observation.output,
      toolchain: [{ name: 'node', available: true, version: 'v22.24.0' }, { name: 'npm', available: true, version: '10.9.9' }],
      capabilitySnapshot: { ...observation.output.capabilitySnapshot, rendering: { blender: false } }
    }
  };
  const snapshot = composeMissionIntelligence({
    receipts: [missing],
    goal: 'Create an original animated 3D model'
  });
  assert.equal(snapshot.execute.nextAction, 'report_known_blocker');
  assert.match(formatMissionIntelligence(snapshot), /CAPABILITY VIEW/);
});

test('compile annotates a committed plan from the observed environment without changing the plan digest', () => {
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
  const view = composeChatCapabilityView({ receipts: [observation], compiledPlan: compiled });
  const annotation = compileMissionCapabilities({
    compiledPlan: compiled,
    environmentGenome: view.environmentGenome
  });
  assert.equal(annotation.planDigest, compiled.planDigest);
  assert.equal(annotation.tasks[0].compatibility.status === 'compatible' || annotation.tasks[0].compatibility.status === 'incomplete', true);
});
