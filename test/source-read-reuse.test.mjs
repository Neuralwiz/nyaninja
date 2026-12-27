import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryIdempotencyStore, runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import {
  findReusableSourceRead, isReusableSourceRead, reusedSourceReadNote
} from '../src/core/source-read-reuse.mjs';

const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
const allow = async () => ({ allowed: true });
const COMMIT = 'a'.repeat(40);
const FILE = 'src/core/computer-working-set.mjs';
const CONTENT = 'export function composeComputerKnowledge() { return { latestLinux: null }; }\n';

function githubRegistry() {
  let reads = 0;
  const registry = new ToolRegistry().register({
    name: 'github_inspect_public_source',
    description: 'Read confirmed-public GitHub source',
    risk: 'read',
    capabilities: ['github.repositories.read'],
    effects: ['network.read'],
    inputSchema: {
      type: 'object',
      properties: {
        repository: { type: 'string' },
        path: { type: 'string' },
        startLine: { type: 'integer' },
        lineCount: { type: 'integer' }
      },
      required: ['repository'],
      additionalProperties: false
    },
    execute: async ({ path }) => {
      reads++;
      return {
        status: 'ok', repository: 'Neuralwiz/nyaninja', commitSha: COMMIT, path,
        content: CONTENT, sourceRead: true, startLine: 1, endLine: 2
      };
    }
  });
  return { registry, reads: () => reads };
}

test('repeat github_inspect_public_source read returns a reused receipt without resending content', async () => {
  const { registry, reads } = githubRegistry();
  const seen = [];
  let turn = 0;
  const args = { repository: 'Neuralwiz/nyaninja', path: FILE };
  const result = await runAgent({
    runId: 'reuse-github-read',
    goal: 'Read the working-set source twice',
    registry, authorizeTool: allow, answerPolicy,
    sourceCommitSha: COMMIT,
    policy: runPolicy({ maxSteps: 6, maxToolCalls: 6 }),
    model: {
      complete: async ({ messages }) => {
        turn++;
        seen.push(messages.filter(message => message.role === 'tool').at(-1)?.content ?? '');
        if (turn <= 2) return { kind: 'tool_calls', calls: [{ id: 'read-' + turn, name: 'github_inspect_public_source', arguments: args }] };
        return { kind: 'final', text: 'The working-set source was already inspected.' };
      }
    }
  });
  assert.equal(result.status, 'completed');
  assert.equal(reads(), 1, 'the identical source read is not executed again');
  const reused = result.receipts.find(receipt => receipt.name === 'github_inspect_public_source' && receipt.status === 'duplicate');
  assert.ok(reused);
  assert.equal(reused.output.reused, true);
  assert.match(reused.output.note, /^already observed at this revision, receipt r[1-9][0-9]*$/);
  assert.equal(typeof reused.output.content, 'undefined');
  assert.match(seen[2], /already observed at this revision, receipt r/);
  assert.equal(seen[2].includes(CONTENT), false, 'the repeated read does not resend file content into context');
});

test('workspace read after a write to that file is fresh', async () => {
  let revision = 1;
  let reads = 0;
  let writes = 0;
  let content = 'original source';
  const registry = new ToolRegistry()
    .register({
      name: 'workspace_read_file',
      description: 'Read a workspace file',
      risk: 'read',
      capabilities: ['workspace.read'],
      effects: ['workspace.read'],
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
      execute: async ({ path }) => {
        reads++;
        return { path, content, sha256: 'b'.repeat(64), workspaceRevision: revision };
      }
    })
    .register({
      name: 'workspace_write_file',
      description: 'Write a workspace file',
      risk: 'write',
      capabilities: ['workspace.write'],
      effects: ['workspace.write'],
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content'],
        additionalProperties: false
      },
      execute: async ({ path, content: next }) => {
        writes++;
        content = next;
        revision++;
        return { path, sha256: 'c'.repeat(64), workspaceRevision: revision };
      }
    });
  let turn = 0;
  const result = await runAgent({
    runId: 'reuse-invalidated-by-write',
    goal: 'Read, edit, then re-read the same file',
    registry, authorizeTool: allow, answerPolicy,
    getWorkspaceRevision: async () => revision,
    policy: runPolicy({ maxSteps: 8, maxToolCalls: 8 }),
    model: {
      complete: async () => {
        turn++;
        if (turn === 1) return { kind: 'tool_calls', calls: [{ id: 'read-1', name: 'workspace_read_file', arguments: { path: FILE } }] };
        if (turn === 2) return { kind: 'tool_calls', calls: [{ id: 'write-1', name: 'workspace_write_file', arguments: { path: FILE, content: 'patched source' } }] };
        if (turn === 3) return { kind: 'tool_calls', calls: [{ id: 'read-2', name: 'workspace_read_file', arguments: { path: FILE } }] };
        return { kind: 'final', text: 'The file was re-read after the write.' };
      }
    }
  });
  assert.equal(result.status, 'completed');
  assert.equal(writes, 1);
  assert.equal(reads, 2, 'a write to the same path invalidates the prior read receipt');
  const second = result.receipts.filter(receipt => receipt.name === 'workspace_read_file');
  assert.equal(second.length, 2);
  assert.equal(second[1].status, 'ok');
  assert.equal(second[1].output.content, 'patched source');
});

test('mutating tools are never reused from a prior receipt', async () => {
  let writes = 0;
  const registry = new ToolRegistry().register({
    name: 'workspace_write_file',
    description: 'Write a workspace file',
    risk: 'write',
    idempotency: 'per_call',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' }, content: { type: 'string' } },
      required: ['path', 'content'],
      additionalProperties: false
    },
    execute: async ({ path }) => { writes++; return { path, ok: true }; }
  });
  let turn = 0;
  const result = await runAgent({
    runId: 'no-reuse-mutating-write',
    goal: 'Write the same file twice',
    registry, authorizeTool: allow, answerPolicy,
    policy: runPolicy({ maxSteps: 6, maxToolCalls: 6 }),
    model: {
      complete: async () => {
        turn++;
        if (turn <= 2) {
          return { kind: 'tool_calls', calls: [{ id: 'write-' + turn, name: 'workspace_write_file', arguments: { path: FILE, content: 'same' } }] };
        }
        return { kind: 'final', text: 'Both writes ran.' };
      }
    }
  });
  assert.equal(result.status, 'completed');
  assert.equal(writes, 2);
  assert.equal(isReusableSourceRead({ name: 'workspace_write_file', risk: 'write' }, { path: FILE }), false);
});

test('read-only product source terminal reads reuse until the workspace digest changes', () => {
  const tool = { name: 'terminal_exec', risk: 'write' };
  const args = { command: 'rg product_source_checkout', cwd: '/opt/nyaninja-source' };
  assert.equal(isReusableSourceRead(tool, args), true);
  assert.equal(isReusableSourceRead(tool, { command: 'npm test', cwd: '/opt/nyaninja-source' }), false);
  const prior = {
    id: 'r7', kind: 'tool', name: 'terminal_exec', status: 'ok',
    input: args,
    output: { exitCode: 0, stdout: 'src/core/computer-working-set.mjs:1', workspaceRevision: 3 }
  };
  const reused = findReusableSourceRead({
    tool, args, receipts: [prior], workspaceRevision: 3
  });
  assert.equal(reused?.id, 'r7');
  const stale = findReusableSourceRead({
    tool, args, receipts: [prior], workspaceRevision: 4
  });
  assert.equal(stale, null);
  assert.equal(reusedSourceReadNote('r7'), 'already observed at this revision, receipt r7');
});

test('repeated identical workspace_search reuses the prior receipt until revision changes', async () => {
  let searches = 0;
  let revision = 2;
  const registry = new ToolRegistry().register({
    name: 'workspace_search',
    description: 'Search the workspace',
    risk: 'read',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' }, pathPrefix: { type: 'string' } },
      required: ['query'],
      additionalProperties: false
    },
    execute: async ({ query }) => {
      searches++;
      return { query, matches: [{ path: FILE, line: 1, text: 'composeComputerKnowledge' }], workspaceRevision: revision };
    }
  });
  let turn = 0;
  const seen = [];
  const result = await runAgent({
    runId: 'reuse-workspace-search',
    goal: 'Search the same symbol twice',
    registry, authorizeTool: allow, answerPolicy,
    getWorkspaceRevision: async () => revision,
    policy: runPolicy({ maxSteps: 6, maxToolCalls: 6 }),
    model: {
      complete: async ({ messages }) => {
        turn++;
        seen.push(messages.filter(message => message.role === 'tool').at(-1)?.content ?? '');
        if (turn <= 2) return { kind: 'tool_calls', calls: [{ id: 'search-' + turn, name: 'workspace_search', arguments: { query: 'product_source_checkout' } }] };
        return { kind: 'final', text: 'The search receipt was reused.' };
      }
    }
  });
  assert.equal(result.status, 'completed');
  assert.equal(searches, 1);
  assert.match(seen[2], /already observed at this revision, receipt r/);
  assert.equal(seen[2].includes('composeComputerKnowledge'), false);
});

test('after a context rebase truncates a prior read, the identical read re-serves the stored content', async () => {
  const payload = 'WORKING_SET_SOURCE_' + 'x'.repeat(1800);
  let reads = 0;
  const registry = new ToolRegistry().register({
    name: 'workspace_read_file',
    description: 'Read a workspace file',
    risk: 'read',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
    execute: async ({ path }) => {
      reads++;
      return { path, content: payload, sha256: 'd'.repeat(64), workspaceRevision: 1 };
    }
  });
  let turn = 0;
  const seen = [];
  const result = await runAgent({
    runId: 'reuse-after-rebase',
    goal: 'Read the working-set source, compact, then read it again',
    registry, authorizeTool: allow, answerPolicy, missionMemory: true,
    getWorkspaceRevision: async () => 1,
    policy: runPolicy({ maxSteps: 8, maxToolCalls: 8, maxContextChars: 800, rebasedToolChars: 400 }),
    model: {
      complete: async ({ messages }) => {
        turn++;
        seen.push(messages.filter(message => message.role === 'tool').at(-1)?.content ?? '');
        if (turn === 1) return { kind: 'tool_calls', calls: [{ id: 'read-1', name: 'workspace_read_file', arguments: { path: FILE } }] };
        if (turn === 2) return { kind: 'tool_calls', calls: [{ id: 'read-other', name: 'workspace_read_file', arguments: { path: 'src/core/agent-loop.mjs' } }] };
        if (turn === 3) return { kind: 'tool_calls', calls: [{ id: 'read-2', name: 'workspace_read_file', arguments: { path: FILE } }] };
        return { kind: 'final', text: 'The working-set source was restored from the stored receipt.' };
      }
    }
  });
  assert.equal(reads, 2, 'the original file is not re-executed; the intervening different file is');
  assert.ok(result.receipts.some(receipt => receipt.kind === 'context' && receipt.name === 'rebase'),
    'the identical re-read happens after a forced context rebase');
  const replayed = result.receipts.find(receipt => receipt.name === 'workspace_read_file' && receipt.status === 'duplicate');
  assert.ok(replayed);
  assert.equal(replayed.output.replayed, true);
  assert.equal(replayed.output.content, payload);
  assert.match(seen[3], /WORKING_SET_SOURCE_/);
  assert.equal(seen[3].includes('already observed at this revision'), false,
    'a pointer is not enough after the original tool message left the compacted context');
});

test('an identical read with no compaction returns a pointer to the still-visible receipt', async () => {
  const { registry, reads } = githubRegistry();
  const seen = [];
  let turn = 0;
  const args = { repository: 'Neuralwiz/nyaninja', path: FILE };
  const result = await runAgent({
    runId: 'reuse-pointer-without-compaction',
    goal: 'Read the same public file twice without compacting',
    registry, authorizeTool: allow, answerPolicy,
    sourceCommitSha: COMMIT,
    policy: runPolicy({ maxSteps: 6, maxToolCalls: 6, maxContextChars: 240000 }),
    model: {
      complete: async ({ messages }) => {
        turn++;
        seen.push(messages.filter(message => message.role === 'tool').at(-1)?.content ?? '');
        if (turn <= 2) return { kind: 'tool_calls', calls: [{ id: 'read-' + turn, name: 'github_inspect_public_source', arguments: args }] };
        return { kind: 'final', text: 'The first receipt is still visible.' };
      }
    }
  });
  assert.equal(reads(), 1);
  assert.equal(result.receipts.some(receipt => receipt.kind === 'context' && receipt.name === 'rebase'), false);
  assert.match(seen[2], /already observed at this revision, receipt r/);
  assert.equal(seen[2].includes(CONTENT), false);
});

test('a different line range is never treated as a duplicate observation', async () => {
  let reads = 0;
  const registry = new ToolRegistry().register({
    name: 'github_inspect_public_source',
    description: 'Read confirmed-public GitHub source',
    risk: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        repository: { type: 'string' }, path: { type: 'string' },
        startLine: { type: 'integer' }, lineCount: { type: 'integer' }
      },
      required: ['repository'],
      additionalProperties: false
    },
    execute: async ({ path, startLine = 1, lineCount = 200 }) => {
      reads++;
      return {
        status: 'ok', repository: 'Neuralwiz/nyaninja', commitSha: COMMIT, path,
        content: 'range-' + startLine + '-' + lineCount, sourceRead: true, startLine, lineCount
      };
    }
  });
  let turn = 0;
  const result = await runAgent({
    runId: 'reuse-different-range',
    goal: 'Read two different ranges of the same file',
    registry, authorizeTool: allow, answerPolicy, sourceCommitSha: COMMIT,
    policy: runPolicy({ maxSteps: 6, maxToolCalls: 6 }),
    model: {
      complete: async () => {
        turn++;
        if (turn === 1) return { kind: 'tool_calls', calls: [{ id: 'range-1', name: 'github_inspect_public_source', arguments: { repository: 'Neuralwiz/nyaninja', path: FILE, startLine: 1, lineCount: 20 } }] };
        if (turn === 2) return { kind: 'tool_calls', calls: [{ id: 'range-2', name: 'github_inspect_public_source', arguments: { repository: 'Neuralwiz/nyaninja', path: FILE, startLine: 21, lineCount: 20 } }] };
        return { kind: 'final', text: 'Both ranges were read.' };
      }
    }
  });
  assert.equal(result.status, 'completed');
  assert.equal(reads, 2, 'a different startLine/lineCount is a fresh observation');
  const receipts = result.receipts.filter(receipt => receipt.name === 'github_inspect_public_source');
  assert.equal(receipts[0].output.content, 'range-1-20');
  assert.equal(receipts[1].status, 'ok');
  assert.equal(receipts[1].output.content, 'range-21-20');
});

test('a workspace revision change invalidates a prior file observation', async () => {
  let revision = 1;
  let reads = 0;
  const registry = new ToolRegistry().register({
    name: 'workspace_read_file',
    description: 'Read a workspace file',
    risk: 'read',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
    execute: async ({ path }) => {
      reads++;
      return { path, content: 'rev-' + revision, sha256: String(revision).padStart(64, '0'), workspaceRevision: revision };
    }
  });
  let turn = 0;
  const result = await runAgent({
    runId: 'reuse-invalidated-by-revision',
    goal: 'Read the same file across a revision change',
    registry, authorizeTool: allow, answerPolicy,
    getWorkspaceRevision: async () => revision,
    policy: runPolicy({ maxSteps: 6, maxToolCalls: 6 }),
    model: {
      complete: async () => {
        turn++;
        if (turn === 1) return { kind: 'tool_calls', calls: [{ id: 'read-1', name: 'workspace_read_file', arguments: { path: FILE } }] };
        if (turn === 2) { revision = 2; return { kind: 'tool_calls', calls: [{ id: 'read-2', name: 'workspace_read_file', arguments: { path: FILE } }] }; }
        return { kind: 'final', text: 'The file was re-read after the revision change.' };
      }
    }
  });
  assert.equal(reads, 2, 'a revision change must not serve the stale observation');
  const readsOut = result.receipts.filter(receipt => receipt.name === 'workspace_read_file');
  assert.equal(readsOut[1].status, 'ok');
  assert.equal(readsOut[1].output.content, 'rev-2');
});

test('terminal commands that differ after the first 2000 characters are not duplicates', async () => {
  let executions = 0;
  const prefix = 'cat ' + 'src/file-'.padEnd(2100, 'a');
  const registry = new ToolRegistry().register({
    name: 'terminal_exec',
    description: 'Run a terminal command',
    risk: 'write',
    inputSchema: {
      type: 'object',
      properties: { command: { type: 'string' }, cwd: { type: 'string' } },
      required: ['command'],
      additionalProperties: false
    },
    execute: async ({ command }) => {
      executions++;
      return { exitCode: 0, stdout: command.slice(-12), workspaceRevision: 1 };
    }
  });
  let turn = 0;
  const result = await runAgent({
    runId: 'reuse-full-terminal-command',
    goal: 'Read two long distinct file lists',
    registry, authorizeTool: allow, answerPolicy,
    getWorkspaceRevision: async () => 1,
    policy: runPolicy({ maxSteps: 6, maxToolCalls: 6 }),
    model: {
      complete: async () => {
        turn++;
        if (turn === 1) return { kind: 'tool_calls', calls: [{ id: 'cat-1', name: 'terminal_exec', arguments: { command: prefix + 'one.mjs', cwd: '/opt/nyaninja-source' } }] };
        if (turn === 2) return { kind: 'tool_calls', calls: [{ id: 'cat-2', name: 'terminal_exec', arguments: { command: prefix + 'two.mjs', cwd: '/opt/nyaninja-source' } }] };
        return { kind: 'final', text: 'Both long reads ran.' };
      }
    }
  });
  assert.equal(result.status, 'completed');
  assert.equal(executions, 2);
  assert.equal(result.receipts.filter(receipt => receipt.name === 'terminal_exec' && receipt.status === 'duplicate').length, 0);
});

test('a product-source edit invalidates a prior terminal read of that checkout', async () => {
  let cats = 0;
  let content = 'before edit';
  const registry = new ToolRegistry().register({
    name: 'terminal_exec',
    description: 'Run a terminal command',
    risk: 'write',
    inputSchema: {
      type: 'object',
      properties: { command: { type: 'string' }, cwd: { type: 'string' } },
      required: ['command'],
      additionalProperties: false
    },
    execute: async ({ command }) => {
      if (command.startsWith('sed ')) {
        content = 'after edit';
        return { exitCode: 0, stdout: '', workspaceRevision: 1 };
      }
      cats++;
      return { exitCode: 0, stdout: content, workspaceRevision: 1 };
    }
  });
  let turn = 0;
  const result = await runAgent({
    runId: 'reuse-invalidated-by-product-edit',
    goal: 'Read, edit, then re-read product source',
    registry, authorizeTool: allow, answerPolicy,
    getWorkspaceRevision: async () => 1,
    policy: runPolicy({ maxSteps: 8, maxToolCalls: 8 }),
    model: {
      complete: async () => {
        turn++;
        if (turn === 1) return { kind: 'tool_calls', calls: [{ id: 'cat-1', name: 'terminal_exec', arguments: { command: 'cat src/app.mjs', cwd: '/opt/nyaninja-source' } }] };
        if (turn === 2) return { kind: 'tool_calls', calls: [{ id: 'edit-1', name: 'terminal_exec', arguments: { command: 'sed -i s/before/after/ src/app.mjs', cwd: '/opt/nyaninja-source' } }] };
        if (turn === 3) return { kind: 'tool_calls', calls: [{ id: 'cat-2', name: 'terminal_exec', arguments: { command: 'cat src/app.mjs', cwd: '/opt/nyaninja-source' } }] };
        return { kind: 'final', text: 'The edited source was read again.' };
      }
    }
  });
  assert.equal(cats, 2, 'a product-checkout edit must force a fresh terminal read');
  const reads = result.receipts.filter(receipt => receipt.name === 'terminal_exec' && receipt.input?.command === 'cat src/app.mjs');
  assert.equal(reads[1].status, 'ok');
  assert.equal(reads[1].output.stdout, 'after edit');
});

test('a changed tool contract does not reuse a prior source receipt', async () => {
  const runId = 'reuse-contract-change';
  const journal = new RunJournal({ runId, store: memoryJournalStore() });
  const idempotency = memoryIdempotencyStore();
  let reads = 0;
  const makeRegistry = version => new ToolRegistry().register({
    name: 'workspace_read_file',
    description: 'Read a workspace file',
    risk: 'read',
    version,
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
    execute: async ({ path }) => {
      reads++;
      return { path, content: 'contract-' + version, sha256: 'e'.repeat(64), workspaceRevision: 1 };
    }
  });
  const first = await runAgent({
    runId, goal: 'Read once', journal, idempotency, registry: makeRegistry('1.0.0'),
    authorizeTool: allow, answerPolicy, getWorkspaceRevision: async () => 1,
    policy: runPolicy({ maxSteps: 1, maxToolCalls: 2 }),
    model: { complete: async () => ({ kind: 'tool_calls', calls: [{ id: 'read-1', name: 'workspace_read_file', arguments: { path: FILE } }] }) }
  });
  assert.equal(first.receipts.some(receipt => receipt.name === 'workspace_read_file' && receipt.status === 'ok'), true);
  const second = await runAgent({
    runId, goal: 'Read once', journal, idempotency, registry: makeRegistry('2.0.0'),
    authorizeTool: allow, answerPolicy, getWorkspaceRevision: async () => 1,
    policy: runPolicy({ maxSteps: 2, maxToolCalls: 2 }),
    model: {
      complete: async ({ messages }) => messages.some(message => message.role === 'tool')
        ? { kind: 'final', text: 'The contract change blocked reuse.' }
        : { kind: 'tool_calls', calls: [{ id: 'read-2', name: 'workspace_read_file', arguments: { path: FILE } }] }
    }
  });
  assert.equal(second.receipts.some(receipt => receipt.name === 'workspace_read_file' && receipt.status === 'duplicate'), false);
  assert.ok(second.receipts.some(receipt => receipt.name === 'workspace_read_file' &&
    (receipt.status === 'unknown' || receipt.output?.reason === 'TOOL_CONTRACT_CHANGED_DURING_RECOVERY' || receipt.status === 'ok')));
});

test('truncated github file content is reused at the same revision instead of fetched again', async () => {
  let reads = 0;
  const longContent = 'export const value = 1;\n'.repeat(500) + '…';
  const registry = new ToolRegistry().register({
    name: 'github_inspect_public_source',
    description: 'Read confirmed-public GitHub source',
    risk: 'read',
    capabilities: ['github.repositories.read'],
    effects: ['network.read'],
    inputSchema: {
      type: 'object',
      properties: { repository: { type: 'string' }, path: { type: 'string' } },
      required: ['repository'],
      additionalProperties: false
    },
    execute: async ({ path }) => {
      reads++;
      return {
        status: 'ok', repository: 'Neuralwiz/nyaninja', commitSha: COMMIT, path,
        content: longContent, sourceRead: true, startLine: 1, endLine: 500
      };
    }
  });
  let turn = 0;
  const args = { repository: 'Neuralwiz/nyaninja', path: FILE };
  const result = await runAgent({
    runId: 'reuse-truncated-github-read',
    goal: 'Read the working-set source twice',
    registry, authorizeTool: allow, answerPolicy,
    sourceCommitSha: COMMIT,
    policy: runPolicy({ maxSteps: 6, maxToolCalls: 6 }),
    model: {
      complete: async () => {
        turn++;
        if (turn <= 2) return { kind: 'tool_calls', calls: [{ id: 'read-' + turn, name: 'github_inspect_public_source', arguments: args }] };
        return { kind: 'final', text: 'The working-set source was already inspected.' };
      }
    }
  });
  assert.equal(reads, 1);
  assert.equal(result.receipts.some(receipt => receipt.name === 'github_inspect_public_source' && receipt.status === 'duplicate'), true);
});
