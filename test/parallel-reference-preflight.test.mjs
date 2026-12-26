import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { resolveDeterministicFirstRead } from '../src/core/deterministic-first-read.mjs';

test('Pattern Engine retrieval begins while Cognitive Skill retrieval is still pending', { timeout: 5000 }, async () => {
  let skillWaiting = true;
  let patternStartedDuringSkill = false;
  let resolveSkill;
  const skillGate = new Promise(resolve => { resolveSkill = resolve; });
  const result = await runAgent({
    runId: 'concurrent-reference-preflight',
    goal: 'Inspect the existing project state',
    registry: new ToolRegistry(),
    cognitiveSkillEngine: {
      hydrate: async () => {},
      retrieveSkills: async () => {
        await skillGate;
        skillWaiting = false;
        return [];
      }
    },
    patternEngine: {
      retrieve: async () => {
        patternStartedDuringSkill = skillWaiting;
        resolveSkill();
        return [];
      }
    },
    model: { complete: async () => ({ kind: 'final', text: 'Inspection needs a workspace.' }) },
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    policy: runPolicy({ maxSteps: 1 })
  });
  assert.equal(patternStartedDuringSkill, true);
  assert.ok(result.status);
});

test('explicit authorized first read starts without blocking on optional references', async () => {
  let skillCalls = 0;
  let patternCalls = 0;
  let actualReads = 0;
  let modelCalls = 0;
  const events = [];
  const registry = new ToolRegistry().register({
    name: 'read_probe', description: 'Read an authorized project observation.',
    risk: 'read', execute: async () => { actualReads++; return { value: 'ready' }; }
  });
  const result = await runAgent({
    runId: 'fast-first-read',
    goal: 'Read project observation',
    initialInspection: 'read_probe', registry,
    cognitiveSkillEngine: {
      retrieveSkills: async () => { skillCalls++; return []; }
    },
    patternEngine: {
      retrieve: async () => { patternCalls++; return []; }
    },
    model: { complete: async () => { modelCalls++; return { kind: 'final', text: 'Read completed.' }; } },
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    onEvent: event => events.push(event),
    policy: runPolicy({ maxSteps: 3 })
  });
  assert.equal(actualReads, 1);
  assert.equal(skillCalls, 0);
  assert.equal(patternCalls, 0);
  assert.ok(modelCalls >= 1);
  assert.ok(events.some(e => e.type === 'agent.reference_preflight_ready' &&
    e.referencePreflightSkipped === true));
  const firstExecution = events.filter(e => e.type === 'agent.first_tool_execution');
  assert.equal(firstExecution.length, 1);
  assert.equal(firstExecution[0].tool, 'read_probe');
  assert.ok(firstExecution[0].timeToFirstToolMs >= 0);
  assert.equal(result.status, 'completed');
});

test('no deterministic first read keeps optional reference lookups enabled', async () => {
  let skillCalls = 0;
  let patternCalls = 0;
  const result = await runAgent({
    runId: 'regular-reference-preflight',
    goal: 'Explain and compare alternative project methods',
    registry: new ToolRegistry(),
    cognitiveSkillEngine: { retrieveSkills: async () => { skillCalls++; return []; } },
    patternEngine: { retrieve: async () => { patternCalls++; return []; } },
    model: { complete: async () => ({ kind: 'final', text: 'No project evidence yet.' }) },
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    policy: runPolicy({ maxSteps: 1 })
  });
  assert.equal(skillCalls, 1);
  assert.equal(patternCalls, 1);
  assert.equal(result.status, 'completed');
});

test('explicit Blender construction uses read-only discovery as its first authorized step', () => {
  const tools = [{ name: 'application_discover', risk: 'read' }];
  const first = resolveDeterministicFirstRead({
    goal: 'Skapa en originell Cinder Warden boss i Blender',
    tools
  });
  assert.equal(first.ready, true);
  assert.deepEqual(first.call, { name: 'application_discover', arguments: {} });
  assert.equal(resolveDeterministicFirstRead({
    goal: 'Vad är Blender och hur fungerar dess modifierare?', tools
  }).ready, false);
  assert.equal(resolveDeterministicFirstRead({
    goal: 'Skapa en original boss i Blender', tools: []
  }).ready, false);
});

test('Blender discovery starts without paid model tool selection', async () => {
  let discoveries = 0;
  let modelCalls = 0;
  const registry = new ToolRegistry().register({
    name: 'application_discover', risk: 'read', description: 'Discover Blender tools.',
    execute: async () => { discoveries++; return { status: 'observed' }; }
  });
  const result = await runAgent({
    runId: 'blender-direct-discovery',
    goal: 'Skapa en originell boss i Blender',
    registry,
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    model: { complete: async () => { modelCalls++; return { kind: 'final', text: 'Discovery completed.' }; } },
    policy: runPolicy({ maxSteps: 3 })
  });
  assert.equal(discoveries, 1);
  assert.ok(modelCalls >= 1);
  assert.equal(result.status, 'completed');
});

test('algorithm evolution candidate still retrieves skills before deterministic first read', async () => {
  let skillCalls = 0;
  let reads = 0;
  const registry = new ToolRegistry().register({
    name: 'read_probe', description: 'Read one probe', risk: 'read',
    execute: async () => { reads++; return { ok: true }; }
  });
  await runAgent({
    runId: 'algorithm-candidate-reference-gate',
    goal: 'Read a probe',
    registry,
    initialInspection: 'read_probe',
    adaptiveToolOrderingCandidate: true,
    cognitiveSkillEngine: {
      retrieveSkills: async () => { skillCalls++; return []; }
    },
    model: { complete: async () => ({ kind: 'final', text: 'Complete.' }) },
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    policy: runPolicy({ maxSteps: 3 })
  });
  assert.equal(skillCalls, 1, 'candidate admission must never be skipped by the fast path');
  assert.equal(reads, 1);
});
