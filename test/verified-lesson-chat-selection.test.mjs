import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';
import './support/cloudflare-stubs.mjs';
import { projectStorage } from './support/project-storage.mjs';
import { RunJournal } from '../src/core/journal.mjs';

const { RepairCoordinator } = await import('../src/runner/repair-coordinator.mjs');

const projectAccessKey = 'b'.repeat(64);
const projectId = 'c'.repeat(32);
const signingKey = Buffer.alloc(32, 7).toString('base64');
const goal = 'Inspect the current project workspace and repair the failing check.';

function sse(output) {
  return new Response('data: ' + JSON.stringify({
    type: 'response.completed',
    response: { model: 'grok-4.7', output }
  }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
}

function answer(text) {
  return sse([{ type: 'message', content: [{ type: 'output_text', text }] }]);
}

function call(name, args, id) {
  return sse([{ type: 'function_call', name, arguments: JSON.stringify(args), call_id: id }]);
}

async function harness() {
  const storage = projectStorage();
  storage.setAlarm = async () => {};
  storage.getAlarm = async () => null;
  storage.deleteAlarm = async () => {};
  const coordinator = new RepairCoordinator({ storage }, { RUNNER_RECEIPT_SIGNING_KEY: signingKey });
  await coordinator.writeWorkspaceFile({
    path: 'src/a.mjs', content: 'export const a = 1;\n', mode: 'create', expectedSha256: null
  });
  return coordinator;
}

function lessonMetadata({ receiptId, receiptHash, resultDigest = 'b'.repeat(64) }) {
  return {
    schema: 'nyaninja/verified-experience-memory/v1',
    projectId,
    verificationStatus: 'passed',
    independentVerifier: true,
    resultDigest,
    sourceDigest: 'c'.repeat(64),
    conclusion: 'Searching found the cause after repeated write failures.',
    sourceReceipt: { runId: 'verified-run', receiptId, receiptHash }
  };
}

async function rememberLesson(coordinator, metadata) {
  await coordinator.rememberProjectMemory({
    projectId,
    kind: 'lesson',
    by: 'agent',
    text: 'Verifierat uppdrag: sökning hittade orsaken efter upprepade skrivfel.',
    source: { missionId: 'mission-old', runId: 'verified-run' },
    metadata
  });
}

async function seedVerifiedExperience(coordinator) {
  const store = {
    list: prefix => coordinator.listJournalEntries({ prefix }),
    append: (key, value) => coordinator.appendJournalEntry({ key, value })
  };
  const journal = new RunJournal({
    runId: 'verified-run', projectId, missionId: 'mission-old', store
  });
  await journal.append({ kind: 'tool', name: 'workspace_write_file', status: 'failed', input: { path: 'src/a.mjs' }, output: { error: 'STALE', workspaceRevision: 1 } });
  await journal.append({ kind: 'tool', name: 'workspace_write_file', status: 'failed', input: { path: 'src/a.mjs' }, output: { error: 'STALE', workspaceRevision: 1 } });
  await journal.append({ kind: 'tool', name: 'workspace_search', status: 'ok', input: { query: 'failing check' }, output: { matches: ['src/a.mjs'], workspaceRevision: 1 } });
  await journal.append({
    kind: 'verification', name: 'independent', status: 'passed',
    output: { status: 'passed', resultDigest: 'b'.repeat(64) }
  });
  const source = await journal.append({
    kind: 'cognition', name: 'cognition.experience_consolidated', status: 'completed',
    output: { sourceDigest: 'c'.repeat(64) }
  });
  await rememberLesson(coordinator, lessonMetadata({ receiptId: source.id, receiptHash: source.hash }));
}

async function runChat(coordinator, { missionId, ip }) {
  const env = {
    OPERATOR_API_TOKEN: 'operator-secret-' + 'o'.repeat(40),
    XAI_API_KEY: 'xai-test-secret',
    RUNNER_RECEIPT_SIGNING_KEY: signingKey,
    RECEIPT_SIGNING_KEY_CONFIGURED: true,
    REPAIR_COORDINATOR: { getByName() { return coordinator; } }
  };
  const presented = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    const tools = (body.tools ?? []).map(tool => tool.name ?? tool.function?.name).filter(Boolean);
    presented.push(tools);
    if (presented.length === 1 && tools[0]) {
      const args = tools[0] === 'workspace_search' ? { query: 'failing check' } : {};
      return call(tools[0], args, 'first-tool');
    }
    return answer('The workspace inspection finished.');
  };
  try {
    const response = await handleRepairControlRequest(new Request('https://repair.example/api/chat', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'cf-connecting-ip': ip,
        'x-nyaninja-project-key': projectAccessKey
      },
      body: JSON.stringify({
        clientMessageId: ('lesson-choice-' + missionId).slice(0, 80),
        message: goal,
        projectId,
        missionId,
        webSearch: false
      })
    }), env);
    const stream = await response.text();
    const done = [...stream.matchAll(/^event: done\ndata: (.+)$/gm)].map(match => JSON.parse(match[1]))[0] ?? null;
    const journal = done?.runId
      ? await coordinator.listJournalEntries({ prefix: 'run:' + done.runId + ':' })
      : [];
    return {
      status: response.status,
      stream,
      done,
      firstTool: presented[0]?.[0] ?? null,
      searchRank: presented[0]?.indexOf('workspace_search') ?? -1,
      writeRank: presented[0]?.indexOf('workspace_write_file') ?? -1,
      modelCalls: presented.length,
      toolReceipts: journal.filter(row => row.kind === 'tool').map(row => row.name)
    };
  } finally {
    globalThis.fetch = original;
  }
}

test('verified experience changes the next chat tool; lesson text alone does not', async () => {
  const control = await runChat(await harness(), {
    missionId: 'mission-lesson-control', ip: '198.51.100.61'
  });
  assert.equal(control.status, 200, control.stream.slice(0, 400));
  assert.equal(control.firstTool, 'workspace_analyze_project');
  assert.deepEqual(control.toolReceipts, ['workspace_analyze_project']);
  assert.equal(control.done.progress.successfulTools, 1);
  assert.equal(control.done.runCostUsd, 0);
  assert.equal(control.done.outcomeVerification, 'not_run');

  const textOnlyCoordinator = await harness();
  await rememberLesson(textOnlyCoordinator, lessonMetadata({
    receiptId: 'r5', receiptHash: 'd'.repeat(64)
  }));
  const textOnly = await runChat(textOnlyCoordinator, {
    missionId: 'mission-lesson-text', ip: '198.51.100.62'
  });
  assert.equal(textOnly.status, 200, textOnly.stream.slice(0, 400));
  assert.equal(textOnly.firstTool, control.firstTool);
  assert.deepEqual(textOnly.toolReceipts, control.toolReceipts);

  const treatedCoordinator = await harness();
  await seedVerifiedExperience(treatedCoordinator);
  const treated = await runChat(treatedCoordinator, {
    missionId: 'mission-lesson-treated', ip: '198.51.100.63'
  });
  assert.equal(treated.status, 200, treated.stream.slice(0, 400));
  assert.equal(treated.firstTool, 'workspace_search');
  assert.equal(treated.searchRank, 0);
  assert.equal(treated.writeRank > control.writeRank, true);
  assert.deepEqual(treated.toolReceipts, ['workspace_search']);
  assert.equal(treated.modelCalls, control.modelCalls);
  assert.equal(treated.done.progress.successfulTools, 1);
  assert.equal(treated.done.runCostUsd, 0);
  assert.equal(treated.done.status, 'completed');
  assert.equal(treated.done.outcomeVerification, 'not_run');
});
