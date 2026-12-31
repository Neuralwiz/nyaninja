import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';

const projectAccessKey = 'b'.repeat(64);
const projectId = 'a'.repeat(32);

function chatEnv() {
  const journalRows = new Map();
  const idempotencyRows = new Map();
  const missionEvents = [];
  const stub = {
    async authorizeProjectAccess({ projectKey }) { return { authorized: projectKey === projectAccessKey }; },
    async appendJournalEntry({ key, value }) { journalRows.set(key, structuredClone(value)); },
    async listJournalEntries({ prefix }) {
      return [...journalRows.entries()].filter(([key]) => key.startsWith(prefix)).map(([, value]) => structuredClone(value));
    },
    async getAgentIdempotency({ key }) { return structuredClone(idempotencyRows.get(key) ?? null); },
    async createAgentIdempotency({ key, value }) { idempotencyRows.set(key, structuredClone(value)); },
    async updateAgentIdempotency({ key, value }) { idempotencyRows.set(key, structuredClone(value)); },
    async getAgentCheckpoint() { return null; },
    async saveAgentCheckpoint() { return { saved: true, version: 1 }; },
    async clearAgentCheckpoint() { return { cleared: true }; },
    async appendMissionEvent(command) {
      missionEvents.push(command);
      return { created: true, event: { seq: missionEvents.length }, mission: { missionId: command.missionId, state: 'accepted' } };
    },
    async getMission(query) {
      return missionEvents.length ? { missionId: query.missionId, state: 'accepted', projectId } : null;
    },
    async listMissionEvents() {
      return missionEvents.map((command, index) => ({
        seq: index + 1, type: command.type, payload: command.payload, actor: command.actor
      }));
    },
    async listBotProfiles() { return []; },
    async listWorkspaceFiles() { return []; },
    async getWorkspaceSnapshot() { return { revision: 1, fileCount: 0, files: [] }; },
    async getWorkspaceRevision() { return 1; },
    async claimMissionRun() {
      return { claimed: true, generation: 1, leaseExpiresAt: new Date(Date.now() + 300_000).toISOString() };
    },
    async heartbeatMissionRun() { return { renewed: true }; },
    async assertMissionRunFence() { return { valid: true, generation: 1 }; },
    async settleMissionRun() { return { settled: true }; },
    async reserveMissionModelCost(input) {
      return {
        reserved: true, duplicate: false,
        budget: {
          budgetMicroUsd: 1_000_000, spentMicroUsd: 0,
          reservedMicroUsd: input.amountMicroUsd,
          remainingMicroUsd: 1_000_000 - input.amountMicroUsd
        }
      };
    },
    async settleMissionModelCost() { return { settled: true, duplicate: false }; },
    async getMissionModelCostBudget() {
      return { budgetMicroUsd: 1_000_000, spentMicroUsd: 0, reservedMicroUsd: 0, remainingMicroUsd: 1_000_000 };
    },
    async listRecentMissions() { return []; },
    async listProjectMemory() { return []; }
  };
  return {
    XAI_API_KEY: 'xai-test-secret',
    RECEIPT_SIGNING_KEY_CONFIGURED: true,
    REPAIR_COORDINATOR: { getByName() { return stub; } },
    NYANINJA_EXECUTION: { getByName() { return {}; } },
    STUDIO_PUBLIC_ORIGIN: 'https://repair.example',
    ARTIFACT_PUBLIC_ORIGIN: 'https://artifacts.repair.example'
  };
}

function runtimeMap(input) {
  for (const item of input ?? []) {
    const text = typeof item?.content === 'string'
      ? item.content
      : Array.isArray(item?.content)
        ? item.content.map(part => part?.text ?? '').join('\n')
        : '';
    if (!text.includes('availableToolNames')) continue;
    const start = text.indexOf('{');
    if (start < 0) continue;
    try { return JSON.parse(text.slice(start)); } catch { return null; }
  }
  return null;
}

test('Studio read-only resource investigation offers compute and application observation tools', async () => {
  const originalFetch = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (_url, init) => {
    captured = JSON.parse(init.body);
    return new Response('data: ' + JSON.stringify({
      type: 'response.completed',
      response: {
        model: captured.model,
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'Jag kontrollerar de tillgängliga resurserna.' }] }]
      }
    }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  try {
    const message = 'Undersök dina faktiska resurser, verktyg, applikationer och compute via nödvändiga read-only kontroller.';
    const response = await handleRepairControlRequest(new Request('https://repair.example/api/chat', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'cf-connecting-ip': '198.51.100.81',
        'x-nyaninja-project-key': projectAccessKey
      },
      body: JSON.stringify({
        clientMessageId: 'readonly-investigation-0001',
        missionId: 'readonly-investigation-mission',
        message, history: [], images: [], webSearch: false, stream: true, projectId
      })
    }), chatEnv());
    const stream = await response.text();
    assert.equal(response.status, 200);
    const offered = (captured?.tools ?? []).map(tool => tool.name).filter(Boolean);
    const map = runtimeMap(captured?.input);
    assert.ok(offered.length > 0, 'the model request must carry authorized tools');
    assert.ok(Array.isArray(map?.availableToolNames) && map.availableToolNames.length > 0,
      'availableToolNames must not be empty for a read-only investigation');
    for (const name of ['computer_observe', 'application_discover', 'engine_runtime_probe']) {
      assert.equal(offered.includes(name), true, name + ' must be offered for runtime investigation');
      assert.equal(map.availableToolNames.includes(name), true, name + ' must appear in the runtime tool map');
    }
    assert.match(JSON.stringify(captured.input), /Match the language|natural Swedish|språk/);
    assert.match(stream, /"status":"completed"/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
