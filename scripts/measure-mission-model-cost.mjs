#!/usr/bin/env node
/**
 * Offline mission cost measurement. Reconstructs Operator request payloads
 * through the real agent loop with a scripted model. Makes no paid xAI calls.
 *
 * Reports per call: serialized bytes, token proxy, prefix shared with the
 * previous call, and estimated grok-4.7 cost using the maintained price table.
 */
import { pathToFileURL } from 'node:url';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { composeChatOperatorSystemPrompt } from '../src/runner/chat-system-prompt.mjs';
import { modelCallCost } from '../src/core/xai-credits.mjs';

const CHARS_PER_TOKEN = 4.16;
const CACHE_BLOCK = 128;

function serializeRequest(messages, tools) {
  const input = [];
  for (const message of messages ?? []) {
    if (message.role === 'assistant' && Array.isArray(message.toolCalls)) {
      for (const call of message.toolCalls) {
        input.push({
          type: 'function_call', call_id: call.id, name: call.name,
          arguments: JSON.stringify(call.arguments ?? {})
        });
      }
    } else if (message.role === 'tool') {
      input.push({
        type: 'function_call_output', call_id: message.toolCallId,
        output: Array.isArray(message.content) ? message.content : String(message.content ?? '')
      });
    } else {
      input.push({ role: message.role, content: message.content });
    }
  }
  const definitions = (tools ?? []).map(tool => ({
    type: 'function', name: tool.name, description: tool.description,
    parameters: tool.inputSchema ?? { type: 'object', properties: {}, additionalProperties: false },
    strict: false
  }));
  return JSON.stringify({ input, tools: definitions });
}

function prefixSharedChars(previous, next) {
  if (!previous) return 0;
  const limit = Math.min(previous.length, next.length);
  let shared = 0;
  while (shared < limit && previous[shared] === next[shared]) shared++;
  return shared;
}

function tokenProxy(chars) {
  return Math.max(0, Math.round(chars / CHARS_PER_TOKEN));
}

function cachedTokenProxy(sharedChars) {
  return Math.floor(tokenProxy(sharedChars) / CACHE_BLOCK) * CACHE_BLOCK;
}

function engineeringRegistry() {
  const names = [
    ['github_diagnose_source', 'read'],
    ['github_inspect_public_source', 'read'],
    ['workspace_analyze_project', 'read'],
    ['workspace_read_file', 'read'],
    ['workspace_search', 'read'],
    ['workspace_list_files', 'read'],
    ['terminal_exec', 'write'],
    ['product_source_checkout', 'write'],
    ['product_source_save_patch', 'write'],
    ['mission_commit_plan', 'write'],
    ['mission_execute_committed', 'write'],
    ['mission_requirement_status', 'read'],
    ['capability_acquire', 'read'],
    ['project_build', 'write'],
    ['workspace_apply_edits', 'write'],
    ['workspace_write_file', 'write'],
    ['computer_observe', 'read'],
    ['github_inspect_source', 'read'],
    ['laboratory_verify', 'read']
  ];
  const file = 'export function computerWorkingSet() {\n' + '  return "' + 'x'.repeat(9000) + '";\n}\n';
  const registry = new ToolRegistry();
  let githubReads = 0;
  for (const [name, risk] of names) {
    registry.register({
      name,
      description: name + ' engineering tool for repository inspection and repair. '.repeat(8),
      risk,
      capabilities: ['project.read'],
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          repository: { type: 'string' },
          command: { type: 'string' },
          query: { type: 'string' }
        },
        additionalProperties: true
      },
      execute: async args => {
        if (name === 'github_inspect_public_source') {
          githubReads++;
          return {
            repository: args.repository ?? 'Neuralwiz/nyaninja',
            path: args.path ?? 'src/core/computer-working-set.mjs',
            commitSha: '7e54a7aed2c4b5709f2e9d3f8e88de8c3c38f679',
            content: file,
            sourceRead: true,
            sha256: 'a'.repeat(64)
          };
        }
        if (name === 'workspace_read_file') return { path: args.path, content: file, sha256: 'b'.repeat(64) };
        if (name === 'terminal_exec') return { exitCode: 0, stdout: 'ok\n' + 'line\n'.repeat(40), stderr: '' };
        if (name === 'laboratory_verify') return { verification: { independent: true, status: 'passed' } };
        return { ok: true, name };
      }
    });
  }
  return { registry, githubReads: () => githubReads };
}

export async function measureMissionModelCost() {
  const goal = 'Reparera computer-working-set och verifiera oberoende';
  const history = [{
    role: 'system',
    content: composeChatOperatorSystemPrompt({
      promptScope: 'full',
      policyMessage: goal,
      ownerGoal: goal,
      message: goal,
      repositoryEngineering: true,
      executionReady: true,
      missionExecutionReady: true
    })
  }];
  const { registry, githubReads } = engineeringRegistry();
  const captures = [];
  let turn = 0;
  const plan = steps => ({ name: 'update_plan', arguments: { plan: steps.map(([title, status, optional]) => ({ title, status, ...(optional === true ? { optional: true } : {}) })) } });
  const calls = (step, ...list) => ({
    kind: 'tool_calls',
    calls: list.map((call, index) => ({ id: 's' + step + '-' + index, ...call }))
  });
  const result = await runAgent({
    runId: 'cost-measure-run',
    goal,
    history,
    registry,
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    missionMemory: true,
    toolCapabilities: ['project.read'],
    repository: 'Neuralwiz/nyaninja',
    sourceCommitSha: '7e54a7aed2c4b5709f2e9d3f8e88de8c3c38f679',
    policy: runPolicy({
      maxSteps: 16,
      maxToolCalls: 24,
      maxContextChars: 160000,
      remainingUsd: 1,
      compactSelfModel: true,
      maxOpenPlanContinuations: 6
    }),
    model: {
      provider: 'xai-responses',
      model: 'grok-4.7',
      complete: async ({ messages, tools }) => {
        turn++;
        captures.push({ turn, serialized: serializeRequest(messages, tools), tools: tools.map(tool => tool.name) });
        if (turn === 1) {
          return calls(1, plan([
            ['Inspect source', 'in_progress'],
            ['Repair', 'pending'],
            ['Independent verification', 'pending'],
            ['Next improvement', 'pending', true]
          ]));
        }
        if (turn === 2) return calls(2, { name: 'github_inspect_public_source', arguments: { repository: 'Neuralwiz/nyaninja', path: 'src/core/computer-working-set.mjs' } });
        if (turn === 3) return calls(3, { name: 'workspace_read_file', arguments: { path: 'src/core/computer-working-set.mjs' } });
        if (turn === 4) return calls(4, { name: 'github_inspect_public_source', arguments: { repository: 'Neuralwiz/nyaninja', path: 'src/core/computer-working-set.mjs' } });
        if (turn === 5) return calls(5, { name: 'terminal_exec', arguments: { command: 'cat src/core/computer-working-set.mjs' } });
        if (turn === 6) return calls(6, { name: 'laboratory_verify', arguments: {} });
        if (turn === 7) {
          return calls(7, plan([
            ['Inspect source', 'done'],
            ['Repair', 'done'],
            ['Independent verification', 'done'],
            ['Next improvement', 'pending', true]
          ]));
        }
        return { kind: 'final', text: 'Repair inspected. Optional next improvement remains open.' };
      }
    }
  });

  let previous = null;
  let totalBytes = 0;
  let totalShared = 0;
  let comparedBytes = 0;
  let estimatedCostUsd = 0;
  const callsOut = captures.map(capture => {
    const shared = prefixSharedChars(previous, capture.serialized);
    const inputTokens = tokenProxy(capture.serialized.length);
    const cachedInputTokens = previous ? Math.min(inputTokens, cachedTokenProxy(shared)) : 0;
    const cost = modelCallCost({
      model: 'grok-4.7',
      usage: {
        input_tokens: inputTokens,
        output_tokens: 80,
        input_tokens_details: { cached_tokens: cachedInputTokens }
      }
    });
    totalBytes += capture.serialized.length;
    estimatedCostUsd += cost.costUsd ?? 0;
    if (previous) {
      totalShared += shared;
      comparedBytes += capture.serialized.length;
    }
    previous = capture.serialized;
    return {
      turn: capture.turn,
      inputBytes: capture.serialized.length,
      inputTokens,
      prefixSharedChars: shared,
      firstDivergentByte: previous ? shared : 0,
      prefixStableShare: capture.serialized.length ? Math.round((shared / capture.serialized.length) * 1000) / 1000 : 0,
      cachedInputTokens,
      estimatedCostUsd: cost.costUsd
    };
  });

  return {
    schema: 'nyaninja/mission-model-cost-measure/v1',
    paidProviderCalls: 0,
    status: result.status,
    reason: result.reason ?? null,
    modelCalls: captures.length,
    githubReads: githubReads(),
    continueOpenPlan: result.receipts.filter(receipt => receipt.name === 'continue_open_plan').map(receipt => ({
      status: receipt.status, reason: receipt.output?.reason ?? null
    })),
    totalInputBytes: totalBytes,
    meanPrefixStableShare: comparedBytes ? Math.round((totalShared / comparedBytes) * 1000) / 1000 : 0,
    estimatedCostUsd: Math.round(estimatedCostUsd * 1e6) / 1e6,
    calls: callsOut
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await measureMissionModelCost();
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
}
