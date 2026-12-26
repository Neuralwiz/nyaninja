import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { contextChars } from '../src/core/mission-memory.mjs';

const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
const allow = async () => ({ allowed: true });

function requestSize(messages, tools) {
  return contextChars(messages) + JSON.stringify((tools ?? []).map(tool => ({
    name: tool?.name ?? null,
    description: tool?.description ?? null,
    parameters: tool?.inputSchema ?? null
  }))).length;
}

test('an ordinary engineering mission presents a focused catalog instead of the full tool list', async () => {
  const registry = new ToolRegistry();
  const engineering = [
    'github_diagnose_source', 'github_inspect_public_source', 'product_source_checkout',
    'product_source_save_patch', 'github_writeback_prepare', 'workspace_read_file',
    'workspace_apply_edits', 'terminal_exec', 'project_build', 'computer_observe',
    'laboratory_world', 'laboratory_verify', 'laboratory_tree_inspect', 'capability_acquire',
    'mission_laboratory_checkout', 'mission_laboratory_inspect', 'mission_laboratory_construct',
    'mission_laboratory_verify', 'mission_laboratory_export', 'mission_laboratory_writeback_prepare',
    'mission_verify_laboratory_checkout', 'mission_verify_laboratory_verify',
    'mission_commit_plan', 'mission_execute_committed'
  ];
  const incidental = [
    'search_web', 'game_asset_generate', 'chat_asset_compile_graph', 'web_scaffold_app',
    'mission_research_role_run', 'engineering_beam_screening'
  ];
  for (const name of [...engineering, ...incidental, ...Array.from({ length: 60 }, (_, index) => 'incidental_' + index)]) {
    registry.register({
      name, risk: 'read', description: name + ' catalog entry',
      capabilities: ['workspace.read'], execute: async () => ({ ok: true })
    });
  }
  let presented = [];
  const result = await runAgent({
    runId: 'engineering-tool-focus',
    goal: 'Reproduce and fix the bounded bug in Neuralwiz/nyaninja where product_source_checkout is missing from LINUX_MUTATION_TOOLS.',
    registry, authorizeTool: allow, answerPolicy, missionMemory: true,
    toolCapabilities: ['workspace.read'],
    policy: runPolicy({ maxSteps: 2, maxToolCalls: 4 }),
    model: {
      complete: async ({ tools }) => {
        presented = tools.map(tool => tool.name);
        return { kind: 'final', text: 'The focused catalog is enough to inspect the defect.' };
      }
    }
  });
  assert.equal(result.status, 'completed');
  assert.ok(presented.length < 48, 'engineering missions must not attach the full ~86-tool catalog');
  assert.ok(presented.length < registry.names().length / 2);
  for (const name of engineering) assert.equal(presented.includes(name), true, name);
  for (const name of incidental) assert.equal(presented.includes(name), false, name);
});

test('multi-step terminal and file-read loops keep serialized model input bounded', async () => {
  const registry = new ToolRegistry()
    .register({
      name: 'terminal_exec', risk: 'read', description: 'Run a command.',
      capabilities: ['workspace.read'],
      execute: async ({ command }) => ({ command, stdout: 'terminal-output-' + 'T'.repeat(12_000) })
    })
    .register({
      name: 'workspace_read_file', risk: 'read', description: 'Read a file.',
      capabilities: ['workspace.read'],
      execute: async ({ path }) => ({ path, sha256: 'a'.repeat(64), content: 'file-body-' + path + '-' + 'F'.repeat(12_000) })
    })
    .register({
      name: 'github_inspect_public_source', risk: 'read', description: 'Read public source.',
      capabilities: ['workspace.read'],
      execute: async ({ path }) => ({ path, content: 'source-' + path + '-' + 'S'.repeat(12_000) })
    });
  const sizes = [];
  let turn = 0;
  const result = await runAgent({
    runId: 'bounded-engineering-context',
    goal: 'Reproduce and fix the bounded bug in Neuralwiz/nyaninja by reading source and running checks.',
    registry, authorizeTool: allow, answerPolicy, missionMemory: true,
    toolCapabilities: ['workspace.read'],
    policy: runPolicy({ maxSteps: 28, maxToolCalls: 60, maxContextChars: 160_000, rebasedToolChars: 6000 }),
    model: {
      complete: async ({ messages, tools }) => {
        turn++;
        sizes.push(requestSize(messages, tools));
        if (turn <= 24) {
          const path = 'src/core/file-' + turn + '.mjs';
          return {
            kind: 'tool_calls',
            calls: [
              { id: 'read-' + turn, name: turn % 2 ? 'workspace_read_file' : 'github_inspect_public_source', arguments: { path, repository: 'Neuralwiz/nyaninja' } },
              { id: 'term-' + turn, name: 'terminal_exec', arguments: { command: 'sed -n 1,80p ' + path } }
            ]
          };
        }
        const latest = messages.filter(message => message.role === 'tool').at(-1);
        assert.match(JSON.stringify(latest?.content ?? ''), /terminal-output-|file-body-|source-/);
        assert.ok(messages.some(message => message.role === 'user' && /Reproduce and fix/.test(String(message.content))));
        return { kind: 'final', text: 'The bounded context still names the files already inspected.' };
      }
    }
  });
  assert.equal(result.status, 'completed');
  assert.ok(sizes.length >= 20);
  const peak = Math.max(...sizes);
  const first = sizes[0];
  const last = sizes.at(-2) ?? sizes.at(-1);
  assert.ok(peak < 120_000, 'serialized input stayed bounded, peak=' + peak);
  assert.ok(last < first + 80_000, 'context did not grow linearly with accumulated tool output');
  const older = result; // durable receipts remain complete even after outbound compaction
  assert.ok(older.receipts.filter(receipt => receipt.kind === 'tool' && receipt.status === 'ok').length >= 20);
  assert.equal(await result.journal.verify(), true);
});
