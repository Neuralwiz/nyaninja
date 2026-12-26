import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';
import {
  COMMITTED_MISSION_REQUIRES_DAG_EXECUTION,
  COMMITTED_MISSION_STATE_UNAVAILABLE,
  blockedTerminalWorkspaceSync,
  evaluateCommittedMissionDirectWriteBlock,
  isCommittedDagExecutionContext,
  terminalWorkspaceMutations
} from '../src/runner/committed-mission-write-guard.mjs';

const sha = value => createHash('sha256').update(value, 'utf8').digest('hex');
const projectAccessKey = 'b'.repeat(64);
const planDigest = 'a'.repeat(64);

test('committed Mission write block is inactive without a compiled plan and fail-closed when state cannot be read', async () => {
  assert.equal(await evaluateCommittedMissionDirectWriteBlock({
    missionId: 'mission-1', projectId: 'project-1',
    projectCoordinator: { async getMission() { return { state: 'accepted' }; } }
  }), null);

  assert.equal(await evaluateCommittedMissionDirectWriteBlock({
    missionId: 'mission-1', projectId: 'project-1',
    projectCoordinator: {
      async getMission() {
        return { state: 'completed', compiledPlan: { planDigest }, planDigest };
      }
    }
  }), null);

  assert.deepEqual(await evaluateCommittedMissionDirectWriteBlock({
    missionId: 'mission-1', projectId: 'project-1',
    projectCoordinator: {
      async getMission() {
        return { state: 'executing', compiledPlan: { planDigest }, planDigest };
      }
    }
  }), {
    status: 'blocked',
    reason: COMMITTED_MISSION_REQUIRES_DAG_EXECUTION,
    planDigest,
    recommendation: 'mission_execute_committed'
  });

  assert.deepEqual(await evaluateCommittedMissionDirectWriteBlock({
    missionId: 'mission-1', projectId: 'project-1',
    projectCoordinator: { async getMission() { throw new Error('MISSION_STORE_DOWN'); } }
  }), { status: 'blocked', reason: COMMITTED_MISSION_STATE_UNAVAILABLE });
});

test('DAG execution context is distinct from ordinary chat tool calls', () => {
  assert.equal(isCommittedDagExecutionContext({ runId: 'chat-1', idempotencyKey: 'k' }), false);
  assert.equal(isCommittedDagExecutionContext({ taskId: 'write-api', claimId: 'claim-1' }), true);
});

test('terminal workspace mutation detection ignores unchanged files and reports writes or deletions', () => {
  const original = { path: 'src/game.js', sha256: sha('let speed = 1;\n'), content: 'let speed = 1;\n' };
  assert.equal(terminalWorkspaceMutations({
    snapshotFiles: [original],
    workspaceFiles: [original],
    exportComplete: true
  }).changed, false);

  const mutated = terminalWorkspaceMutations({
    snapshotFiles: [original],
    workspaceFiles: [{ path: 'src/game.js', sha256: sha('let speed = 2;\n'), content: 'let speed = 2;\n' }],
    exportComplete: true
  });
  assert.deepEqual(mutated.mutated, ['src/game.js']);
  assert.equal(mutated.changed, true);

  const deleted = terminalWorkspaceMutations({
    snapshotFiles: [original],
    workspaceFiles: [],
    exportComplete: true
  });
  assert.deepEqual(deleted.deleted, ['src/game.js']);

  const blocked = blockedTerminalWorkspaceSync({
    snapshot: { revision: 4 },
    mutations: mutated,
    reason: COMMITTED_MISSION_REQUIRES_DAG_EXECUTION
  });
  assert.equal(blocked.complete, false);
  assert.equal(blocked.saved.length, 0);
  assert.deepEqual(blocked.rejected, [{ path: 'src/game.js', reason: COMMITTED_MISSION_REQUIRES_DAG_EXECUTION }]);
});

test('chat runtime wires the committed-plan write block onto workspace_edit_file and terminal_exec sync-back', async () => {
  const source = await readFile(new URL('../src/runner/chat-runtime.mjs', import.meta.url), 'utf8');
  assert.match(source, /createWorkspaceEditTools\([\s\S]*committedMissionDirectWriteBlock\(\)/);
  assert.match(source, /name: 'workspace_write_file'[\s\S]*committedMissionDirectWriteBlock\(\)/);
  assert.match(source, /terminalWorkspaceMutations\(/);
  assert.match(source, /isCommittedDagExecutionContext\(context\)/);
  assert.match(source, /blockedTerminalWorkspaceSync\(/);
  assert.doesNotMatch(source, /wrapLaboratoryToolForChat\([\s\S]{0,200}committedMissionDirectWriteBlock/);
});

function memoryCoordinator({ mission }) {
  const files = new Map();
  const journalRows = new Map();
  const idempotencyRows = new Map();
  const checkpointRows = new Map();
  const writes = [];
  let revision = 1;
  const fileRecord = (path, content) => ({
    path, content, sha256: sha(content), version: (files.get(path)?.version ?? 0) + 1
  });
  return {
    files, writes,
    async authorizeProjectAccess({ projectKey }) { return { authorized: projectKey === projectAccessKey }; },
    async getMission() { return structuredClone(mission); },
    async appendMissionEvent(command) {
      return { created: true, event: { seq: 1, type: command.type, payload: command.payload }, mission: structuredClone(mission) };
    },
    async listMissionEvents() { return []; },
    async listEvents() { return []; },
    async appendJournalEntry({ key, value }) {
      if (journalRows.has(key)) throw new Error('JOURNAL_APPEND_ONLY');
      journalRows.set(key, structuredClone(value));
    },
    async listJournalEntries({ prefix }) {
      return [...journalRows.entries()].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => structuredClone(value));
    },
    async getAgentIdempotency({ key }) { return structuredClone(idempotencyRows.get(key) ?? null); },
    async createAgentIdempotency({ key, value }) {
      if (idempotencyRows.has(key)) throw new Error('IDEMPOTENCY_ALREADY_EXISTS');
      idempotencyRows.set(key, structuredClone(value));
    },
    async updateAgentIdempotency({ key, value }) { idempotencyRows.set(key, structuredClone(value)); },
    async getAgentCheckpoint({ runId }) { return structuredClone(checkpointRows.get(runId) ?? null); },
    async saveAgentCheckpoint({ runId, expectedVersion = 0, checkpoint }) {
      const prior = checkpointRows.get(runId), version = prior?.version ?? 0;
      if (version !== expectedVersion) return { saved: false, reason: 'AGENT_CHECKPOINT_VERSION_CONFLICT', version };
      checkpointRows.set(runId, { version: version + 1, checkpoint: structuredClone(checkpoint) });
      return { saved: true, version: version + 1 };
    },
    async clearAgentCheckpoint({ runId, expectedVersion }) {
      const prior = checkpointRows.get(runId);
      if (!prior || (expectedVersion !== undefined && prior.version !== expectedVersion)) return { cleared: false };
      checkpointRows.delete(runId);
      return { cleared: true };
    },
    async claimMissionRun() { return { claimed: true, generation: 1, leaseExpiresAt: new Date(Date.now() + 300_000).toISOString() }; },
    async heartbeatMissionRun() { return { renewed: true }; },
    async assertMissionRunFence() { return { valid: true, generation: 1 }; },
    async settleMissionRun() { return { settled: true }; },
    async getMissionRunLease() { return null; },
    async reserveMissionModelCost(input) {
      return { reserved: true, duplicate: false, budget: { budgetMicroUsd: 1_000_000, spentMicroUsd: 0, reservedMicroUsd: input.amountMicroUsd, remainingMicroUsd: 1_000_000 - input.amountMicroUsd } };
    },
    async settleMissionModelCost() { return { settled: true, duplicate: false }; },
    async listProjectAssets() { return []; },
    async listWorkspaceFiles() {
      return [...files.values()].map(file => ({ path: file.path, sha256: file.sha256, version: file.version }));
    },
    async getWorkspaceSnapshot() {
      return { revision, fileCount: files.size, files: [...files.values()].map(file => ({ path: file.path, sha256: file.sha256, version: file.version })) };
    },
    async getWorkspaceRevision() { return revision; },
    async getWorkspaceExecutionSnapshot() {
      return {
        revision,
        files: [...files.values()].map(file => ({ path: file.path, content: file.content, sha256: file.sha256, version: file.version })),
        totalBytes: [...files.values()].reduce((sum, file) => sum + Buffer.byteLength(file.content), 0)
      };
    },
    async readWorkspaceFile({ path, offset = 0, maxChars = 24000 }) {
      const file = files.get(path);
      if (!file) return null;
      const content = file.content.slice(offset, offset + maxChars);
      return { path, content, sha256: file.sha256, version: file.version, nextOffset: offset + content.length < file.content.length ? offset + content.length : null };
    },
    async writeWorkspaceFile({ path, content, mode, expectedSha256 }) {
      writes.push({ path, content, mode, expectedSha256 });
      const current = files.get(path) ?? null;
      if (mode === 'create' && current) throw new Error('PROJECT_WORKSPACE_CONCURRENT_MODIFICATION');
      if ((current?.sha256 ?? null) !== (expectedSha256 ?? null) && !(mode === 'create' && expectedSha256 == null && !current)) {
        throw new Error('PROJECT_WORKSPACE_CONCURRENT_MODIFICATION');
      }
      const stored = fileRecord(path, content);
      files.set(path, stored);
      revision += 1;
      return { path, sha256: stored.sha256, version: stored.version, created: mode === 'create' };
    },
    async applyWorkspaceEdits({ edits }) {
      writes.push({ apply: edits });
      const stored = [];
      for (const edit of edits) {
        if ((files.get(edit.path)?.sha256 ?? null) !== (edit.expectedSha256 ?? null)) {
          throw new Error('PROJECT_WORKSPACE_CONCURRENT_MODIFICATION');
        }
        if (edit.op === 'delete') files.delete(edit.path);
        else files.set(edit.path, fileRecord(edit.path, edit.content));
        const file = files.get(edit.path);
        stored.push({ path: edit.path, sha256: file?.sha256 ?? null, version: file?.version ?? null, revision: revision + 1 });
      }
      const previousRevision = revision;
      revision += 1;
      return { files: stored, previousRevision, revision, appliedAt: '2026-12-26T00:00:00.000Z' };
    },
    async deleteWorkspaceFile({ path, expectedSha256 }) {
      writes.push({ delete: path, expectedSha256 });
      files.delete(path);
      revision += 1;
      return { path, deleted: true };
    }
  };
}

async function runChatTool({ coordinator, execution = null, toolName, args, message, ip }) {
  const originalFetch = globalThis.fetch;
  const xaiCalls = [];
  const completed = output => new Response(
    'data: ' + JSON.stringify({ type: 'response.completed', response: { model: 'grok-4.7', output } }) + '\n\n',
    { headers: { 'content-type': 'text/event-stream' } }
  );
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    xaiCalls.push(body);
    if (xaiCalls.length === 1) {
      return completed([{ type: 'function_call', call_id: 'guard-call-1', name: toolName, arguments: JSON.stringify(args) }]);
    }
    return completed([{ type: 'message', content: [{ type: 'output_text', text: 'Klart.' }] }]);
  };
  try {
    const projectId = 'e'.repeat(32);
    const result = await handleRepairControlRequest(new Request('https://repair.example/api/chat', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'cf-connecting-ip': ip,
        'x-nyaninja-project-key': projectAccessKey
      },
      body: JSON.stringify({
        clientMessageId: 'committed-write-guard-' + ip.replaceAll('.', ''),
        missionId: 'committed-write-guard-mission',
        message, projectId, history: [], webSearch: false
      })
    }), {
      XAI_API_KEY: 'xai-test-secret',
      RECEIPT_SIGNING_KEY_CONFIGURED: true,
      GAME_ASSETS: { get: async () => null },
      REPAIR_COORDINATOR: { getByName() { return coordinator; } },
      ...(execution ? { NYANINJA_EXECUTION: { getByName() { return execution; } } } : {})
    });
    const stream = await result.text();
    const toolOutput = xaiCalls.flatMap(call => call.input ?? [])
      .find(item => item.type === 'function_call_output' && item.call_id === 'guard-call-1');
    return { status: result.status, stream, xaiCalls, toolOutput: toolOutput ? JSON.parse(toolOutput.output) : null };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test('workspace_edit_file and workspace_write_file are blocked while a committed plan is active', async () => {
  const original = 'let speed = 1;\n';
  const coordinator = memoryCoordinator({
    mission: { missionId: 'committed-write-guard-mission', state: 'executing', compiledPlan: { planDigest }, planDigest }
  });
  coordinator.files.set('src/game.js', { path: 'src/game.js', content: original, sha256: sha(original), version: 1 });

  const edit = await runChatTool({
    coordinator,
    toolName: 'workspace_edit_file',
    args: { path: 'src/game.js', oldString: 'speed = 1', newString: 'speed = 2', expectedSha256: sha(original) },
    message: 'Change the player speed in src/game.js.',
    ip: '198.51.100.201'
  });
  assert.equal(edit.status, 200);
  assert.equal(edit.toolOutput?.output?.reason ?? edit.toolOutput?.reason, COMMITTED_MISSION_REQUIRES_DAG_EXECUTION);
  assert.equal(coordinator.files.get('src/game.js').content, original);
  assert.equal(coordinator.writes.length, 0);

  const write = await runChatTool({
    coordinator,
    toolName: 'workspace_write_file',
    args: { path: 'src/game.js', content: 'let speed = 3;\n', mode: 'replace', expectedSha256: sha(original) },
    message: 'Replace src/game.js with a new speed value.',
    ip: '198.51.100.202'
  });
  assert.equal(write.toolOutput?.output?.reason ?? write.toolOutput?.reason, COMMITTED_MISSION_REQUIRES_DAG_EXECUTION);
  assert.equal(coordinator.files.get('src/game.js').content, original);
  assert.equal(coordinator.writes.length, 0);
});

test('workspace_edit_file remains allowed when no committed plan is active', async () => {
  const original = 'let speed = 1;\n';
  const coordinator = memoryCoordinator({
    mission: { missionId: 'committed-write-guard-mission', state: 'accepted' }
  });
  coordinator.files.set('src/game.js', { path: 'src/game.js', content: original, sha256: sha(original), version: 1 });

  const edit = await runChatTool({
    coordinator,
    toolName: 'workspace_edit_file',
    args: { path: 'src/game.js', oldString: 'speed = 1', newString: 'speed = 2', expectedSha256: sha(original) },
    message: 'Change the player speed in src/game.js.',
    ip: '198.51.100.203'
  });
  assert.equal(edit.status, 200);
  assert.equal(coordinator.files.get('src/game.js').content, 'let speed = 2;\n');
  assert.equal(coordinator.writes.length, 1);
});

test('terminal_exec keeps read-only inspection and blocks mutated workspace sync-back during a committed plan', async () => {
  const original = 'let speed = 1;\n';
  const coordinator = memoryCoordinator({
    mission: { missionId: 'committed-write-guard-mission', state: 'executing', compiledPlan: { planDigest }, planDigest }
  });
  coordinator.files.set('src/game.js', { path: 'src/game.js', content: original, sha256: sha(original), version: 1 });

  const readOnly = await runChatTool({
    coordinator,
    execution: {
      async setWorkspaceManifest() {},
      async executeTerminal(_input, snapshot) {
        return {
          success: true, exitCode: 0, stdout: snapshot.files[0].content, stderr: '',
          session: { cwd: '/workspace' }, workspaceFiles: snapshot.files, workspaceExportComplete: true
        };
      }
    },
    toolName: 'terminal_exec',
    args: { command: 'cat src/game.js', cwd: '/workspace' },
    message: 'Debug this codebase and inspect src/game.js with a terminal command.',
    ip: '198.51.100.214'
  });
  assert.equal(readOnly.status, 200);
  assert.equal(readOnly.toolOutput?.output?.workspaceSync?.complete ?? readOnly.toolOutput?.workspaceSync?.complete, true);
  assert.equal(coordinator.writes.length, 0);
  assert.equal(coordinator.files.get('src/game.js').content, original);

  const mutated = await runChatTool({
    coordinator,
    execution: {
      async setWorkspaceManifest() {},
      async executeTerminal() {
        const content = 'let speed = 9;\n';
        return {
          success: true, exitCode: 0, stdout: 'wrote file', stderr: '',
          session: { cwd: '/workspace' },
          workspaceFiles: [{ path: 'src/game.js', content, sha256: sha(content) }],
          workspaceExportComplete: true
        };
      }
    },
    toolName: 'terminal_exec',
    args: { command: 'printf "let speed = 9;\\n" > src/game.js', cwd: '/workspace' },
    message: 'Debug this codebase and fix the failing tests by editing src/game.js.',
    ip: '198.51.100.215'
  });
  const sync = mutated.toolOutput?.output?.workspaceSync ?? mutated.toolOutput?.workspaceSync;
  assert.equal(sync?.complete, false);
  assert.equal(sync?.reason, COMMITTED_MISSION_REQUIRES_DAG_EXECUTION);
  assert.equal(coordinator.files.get('src/game.js').content, original);
  assert.equal(coordinator.writes.length, 0);
});

test('terminal_exec still syncs mutated files when no committed plan is active', async () => {
  const original = 'let speed = 1;\n';
  const coordinator = memoryCoordinator({
    mission: { missionId: 'committed-write-guard-mission', state: 'accepted' }
  });
  coordinator.files.set('src/game.js', { path: 'src/game.js', content: original, sha256: sha(original), version: 1 });

  const mutated = await runChatTool({
    coordinator,
    execution: {
      async setWorkspaceManifest() {},
      async executeTerminal() {
        const content = 'let speed = 4;\n';
        return {
          success: true, exitCode: 0, stdout: 'wrote file', stderr: '',
          session: { cwd: '/workspace' },
          workspaceFiles: [{ path: 'src/game.js', content, sha256: sha(content) }],
          workspaceExportComplete: true
        };
      }
    },
    toolName: 'terminal_exec',
    args: { command: 'printf "let speed = 4;\\n" > src/game.js', cwd: '/workspace' },
    message: 'Debug this codebase and fix the failing tests by editing src/game.js.',
    ip: '198.51.100.216'
  });
  assert.equal(mutated.status, 200);
  assert.equal(coordinator.files.get('src/game.js').content, 'let speed = 4;\n');
  assert.equal(coordinator.writes.some(item => item.path === 'src/game.js'), true);
});
