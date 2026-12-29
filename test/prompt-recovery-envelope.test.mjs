import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { composeChatOperatorSystemPrompt } from '../src/runner/chat-system-prompt.mjs';
import {
  gameProductionGuidance,
  selectGameProductionGuidance,
  GAME_PRODUCTION_TURN_GUIDANCE_LIMIT
} from '../src/core/game-production-guidance.mjs';
import {
  blenderInvokeRecovery,
  blenderOperationCatalog
} from '../src/core/blender-operations.mjs';
import {
  buildExecutionRecoveryEnvelope,
  buildExecutionRecoveryInstruction,
  classifyExecutionBlocker,
  parseRecoveryEnvelopeMessage
} from '../src/core/execution-recovery.mjs';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';

const GAME_BIBLE = 'OPEN-VOCABULARY GAME DESIGN CONTRACT';
const BLENDER_WALL = 'every operations[] item is {op, args}';

test('game turns never dump the 65k production bible or the duplicated Blender procedure wall', () => {
  const bible = gameProductionGuidance({ newGame: true, slotRequested: false });
  assert.ok(bible.length > 40_000, 'reference corpus remains available: ' + bible.length);

  const selected = selectGameProductionGuidance({
    message: 'Build a multiplayer open-world game',
    policyMessage: 'Build a multiplayer open-world game',
    newGame: true
  });
  assert.ok(selected.chunks.length >= 1 && selected.chunks.length <= 3);
  assert.ok(selected.text.length <= GAME_PRODUCTION_TURN_GUIDANCE_LIMIT);

  const prompt = composeChatOperatorSystemPrompt({
    promptScope: 'full',
    message: 'Build a multiplayer open-world game',
    policyMessage: 'Build a multiplayer open-world game',
    newGameCreation: true,
    workspaceAvailable: true,
    executionReady: true
  });
  assert.doesNotMatch(prompt, new RegExp(GAME_BIBLE));
  assert.doesNotMatch(prompt, /SOCIAL WORLD SPECIALIZATION/);
  assert.doesNotMatch(prompt, /SLOT DOMAIN SPECIALIZATION/);
  assert.doesNotMatch(prompt, new RegExp(BLENDER_WALL));
  assert.doesNotMatch(prompt, /do not abandon Blender for an unstored graph draft/i);
  assert.ok(prompt.length < bible.length / 2, 'game prompt bytes ' + prompt.length);
  assert.ok(prompt.includes(selected.text));
});

test('no contradictory graph-vs-Blender orders remain in recovery, catalog or tool descriptions', async () => {
  const recovery = blenderInvokeRecovery({ code: 'BLENDER_OPERATION_UNKNOWN' });
  assert.doesNotMatch(recovery.next, /Do not switch to chat_asset_compile_graph/);
  assert.match(recovery.next, /choose another authorized construction method/);
  assert.match(recovery.next, /Blender measurement/);

  const catalog = blenderOperationCatalog();
  assert.doesNotMatch(catalog.note, /Do not switch to chat_asset_compile_graph/);

  const assetTools = await readFile(new URL('../src/core/chat-asset-tools.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(assetTools, /Prefer for novel anatomy/);
  assert.match(assetTools, /Choose this path or Blender construction/);

  const prompt = await readFile(new URL('../src/runner/chat-system-prompt.mjs', import.meta.url), 'utf8');
  const loop = await readFile(new URL('../src/core/agent-loop.mjs', import.meta.url), 'utf8');
  const runtime = await readFile(new URL('../src/runner/chat-runtime.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(prompt, /do not abandon Blender/i);
  assert.doesNotMatch(loop, /Do not abandon Blender for chat_asset_compile_graph/);
  assert.doesNotMatch(runtime, /CAPABILITY-FIRST EXECUTION CONTRACT/);
});

test('recovery instructions are compact JSON envelopes rather than stacked prose essays', () => {
  const diagnosis = classifyExecutionBlocker({
    code: 'BLENDER_OPERATION_UNKNOWN',
    toolName: 'application_invoke',
    outcomeStatus: 'blocked',
    toolRisk: 'write',
    sideEffect: 'none'
  });
  const envelope = buildExecutionRecoveryEnvelope({
    toolName: 'application_invoke',
    diagnosis,
    availableTools: ['application_discover', 'chat_asset_compile_graph'],
    runId: 'run-1',
    delta: { nextAction: 'correct_arguments' }
  });
  assert.equal(envelope.schema, 'nyaninja/execution-recovery-envelope/v1');
  assert.equal(envelope.code, 'BLENDER_OPERATION_UNKNOWN');
  assert.equal(envelope.category, 'invalid_arguments');
  assert.equal(envelope.recoverable, true);
  assert.deepEqual(envelope.allowed_actions, ['correct_arguments']);
  assert.equal(typeof envelope.hint, 'string');

  const instruction = buildExecutionRecoveryInstruction({
    toolName: 'application_invoke',
    diagnosis,
    runId: 'run-1'
  });
  assert.match(instruction, /^EXECUTION RECOVERY ENVELOPE\n/);
  assert.doesNotMatch(instruction, /EXECUTION RECOVERY DECISION/);
  assert.doesNotMatch(instruction, /ADAPTIVE STRATEGY ENGINE/);
  assert.doesNotMatch(instruction, /CLOSED LOOP DECISION/);
  const parsed = parseRecoveryEnvelopeMessage(instruction);
  assert.equal(parsed.code, 'BLENDER_OPERATION_UNKNOWN');
  assert.ok(instruction.length < 1200, 'recovery envelope bytes ' + instruction.length);
});

test('a failed tool turn injects one JSON recovery envelope into the Operator context', async () => {
  const registry = new ToolRegistry().register({
    name: 'application_invoke',
    description: 'Invoke Blender',
    risk: 'write',
    inputSchema: { type: 'object', properties: { applicationId: { type: 'string' } }, required: ['applicationId'] },
    execute: async () => {
      const error = new Error('BLENDER_OPERATION_UNKNOWN');
      error.recovery = blenderInvokeRecovery({ code: 'BLENDER_OPERATION_UNKNOWN' });
      throw error;
    }
  });
  const seen = [];
  let turn = 0;
  const model = {
    complete: async ({ messages }) => {
      turn += 1;
      seen.push(messages.filter(message => message.role === 'system').map(message => message.content).join('\n'));
      if (turn === 1) {
        return {
          kind: 'tool_calls',
          calls: [{ id: 'c1', name: 'application_invoke', arguments: { applicationId: 'blender' } }]
        };
      }
      return { kind: 'final', text: 'Stopped after the validation error.' };
    }
  };
  const result = await runAgent({
    runId: 'recovery-envelope',
    goal: 'Construct the model',
    model,
    registry,
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    policy: runPolicy({ maxSteps: 4, maxToolCalls: 4, maxCallsPerStep: 2 })
  });
  assert.equal(result.status, 'completed');
  const recoveryTurn = seen.find(text => /EXECUTION RECOVERY ENVELOPE/.test(text));
  assert.ok(recoveryTurn, 'recovery envelope missing from model context');
  assert.doesNotMatch(recoveryTurn, /EXECUTION RECOVERY DECISION/);
  assert.doesNotMatch(recoveryTurn, /ADAPTIVE STRATEGY ENGINE/);
  assert.doesNotMatch(recoveryTurn, /CLOSED LOOP DECISION/);
  assert.doesNotMatch(recoveryTurn, /BLENDER INVOKE RECOVERY/);
  assert.doesNotMatch(recoveryTurn, /Do not abandon Blender/);
  const envelopeLine = recoveryTurn.split('\n').find(line => line.startsWith('{') && line.includes('execution-recovery-envelope'));
  assert.ok(envelopeLine, recoveryTurn.slice(0, 400));
  const envelope = JSON.parse(envelopeLine);
  assert.equal(envelope.code, 'BLENDER_OPERATION_UNKNOWN');
  assert.equal(envelope.delta.blender.recoverable, true);
  assert.doesNotMatch(envelope.delta.blender.next, /Do not switch to chat_asset_compile_graph/);
});
