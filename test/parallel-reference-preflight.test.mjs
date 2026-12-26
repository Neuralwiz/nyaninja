import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';

test('Pattern Engine retrieval begins while Cognitive Skill retrieval is still pending', async () => {
  let skillWaiting = false;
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
        skillWaiting = true;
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
