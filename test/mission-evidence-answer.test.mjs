import test from 'node:test';
import assert from 'node:assert/strict';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';
import { chatAnswerPolicy } from '../src/runner/answer-evidence-policy.mjs';
import { composeChatDeliveryAnswer } from '../src/runner/chat-http-handler.mjs';
import { readMissionDiagnostics, createMissionReadDiagnosticsTool } from '../src/runner/mission-read-diagnostics.mjs';
import { composeChatOperatorSystemPrompt } from '../src/runner/chat-system-prompt.mjs';
import { chatAgentPolicy } from '../src/runner/chat-policy.mjs';
import { composeSourceInspectAllowlist } from '../src/core/source-inspect-allowlist.mjs';

const PROJECT = 'a'.repeat(32);
const MISSION = 'mission-earlier-1';
const RUN = 'chat-run-1';

test('a missing source keeps the rest of the answer and records failed commands', async () => {
  const policy = chatAnswerPolicy();
  const receipts = [
    { kind: 'tool', name: 'github_inspect_public_source', status: 'failed', output: { sourceRead: false, failureCode: 'GITHUB_FILE_NOT_FOUND' } },
    { kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'sed -n 1,20p src/missing.mjs' }, output: { exitCode: 2 } }
  ];
  const stripped = await policy.strip('Terminalen svarade att filen saknas. Journalen visade AGENT_IDEMPOTENCY_VALUE_TOO_LARGE.', receipts);
  assert.match(stripped, /Journalen visade AGENT_IDEMPOTENCY_VALUE_TOO_LARGE/);
  assert.match(stripped, /Källan lästes inte/);
  assert.match(stripped, /src\/missing\.mjs/);
  assert.doesNotMatch(stripped, /^Källan lästes inte/);
});

test('an unread required source is blocked and the preserved answer is delivered', () => {
  const answer = composeChatDeliveryAnswer({
    status: 'blocked',
    reason: 'SOURCE_NOT_READ',
    answer: 'Journalen visade felet. Källan lästes inte.'
  });
  assert.match(answer, /Journalen visade felet/);
});

test('mission diagnostics stay inside the authorized project and omit raw payloads', async () => {
  const store = memoryJournalStore();
  const journal = new RunJournal({ runId: RUN, store, projectId: PROJECT, missionId: MISSION });
  await journal.append({
    kind: 'tool', name: 'terminal_exec', status: 'failed',
    input: { command: 'cat /secret', cookie: 'session=abc' },
    output: { failureCode: 'ENOENT', stderr: 'private payload' }
  });
  await journal.append({
    kind: 'model', name: 'complete', status: 'ok',
    input: {},
    output: { telemetry: { model: 'grok-4.7', inputTokens: 1200, cachedInputTokens: 40, outputTokens: 80, costUsd: 0.01, costSource: 'provider' } }
  });
  const coordinator = {
    async getMission({ projectId, missionId }) {
      if (projectId !== PROJECT || missionId !== MISSION) return null;
      return { projectId, missionId, goal: 'Inspect the journal' };
    },
    async listMissionEvents() {
      return [{ type: 'mission.agent_run_started', payload: { runId: RUN } }, { type: 'mission.agent_run_completed', payload: { status: 'blocked' } }];
    },
    async listJournalEntries({ prefix }) { return store.list(prefix); },
    async listRecentMissions() { return [{ projectId: PROJECT, missionId: MISSION, status: 'blocked' }]; }
  };
  const result = await readMissionDiagnostics({ coordinator, projectId: PROJECT, currentMissionId: MISSION, limit: 10 });
  assert.equal(result.projectId, PROJECT);
  assert.equal(result.chainIntegrity, 'verified');
  assert.equal(result.items.some(item => item.name === 'terminal_exec' && item.status === 'failed'), true);
  assert.equal(result.items.some(item => item.telemetry?.inputTokens === 1200 && item.telemetry.cachedInputTokens === 40), true);
  const encoded = JSON.stringify(result);
  assert.equal(encoded.includes('session=abc'), false);
  assert.equal(encoded.includes('private payload'), false);
  await assert.rejects(() => readMissionDiagnostics({
    coordinator, projectId: PROJECT, missionId: 'other-mission'
  }), /MISSION_NOT_FOUND/);
  const tool = createMissionReadDiagnosticsTool({ coordinator, projectId: PROJECT, missionId: MISSION });
  assert.equal(tool.name, 'mission_read_diagnostics');
  assert.equal(composeSourceInspectAllowlist({ repositoryKnown: true, workspaceRead: true }).includes('mission_read_diagnostics'), true);
});

test('construction context keeps the critic image budget', () => {
  assert.equal(chatAgentPolicy({ message: 'Build a 3D model in Blender of a core and an arm.' }).maxContextImages, 12);
});

test('representative operator prompt size is measured before and after catalog exposure', () => {
  const prompt = composeChatOperatorSystemPrompt({
    promptScope: 'full',
    policyMessage: 'Inspect the production journal for mission fbe47914 and report confirmed causes.',
    ownerGoal: 'Inspect the production journal for mission fbe47914 and report confirmed causes.',
    workspaceAvailable: true,
    repositoryEngineering: true
  });
  const chars = prompt.length;
  const approxTokens = Math.ceil(chars / 4);
  assert.ok(chars > 1000);
  assert.ok(approxTokens < 20000, 'system prompt alone should stay below the 55k production input');
});
