import test from 'node:test';
import assert from 'node:assert/strict';
import { RunJournal } from '../src/core/journal.mjs';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';
import { createDelegatedAgentGrantStore } from '../src/runner/delegated-agent-grant-store.mjs';
import { consolidateMissionExperience } from '../src/reality/experience-consolidation.mjs';
import { runMissionIntelligencePulse } from '../src/core/mission-intelligence-pulse.mjs';
import {
  FRICTION_OBSERVATION_SCHEMA,
  createMirrorPacket,
  forwardMirrorPacket,
  recordFrictionObservation,
  verifyFrictionObservation
} from '../src/reality/friction-observation.mjs';

async function liveJournal() {
  const journal = new RunJournal({
    runId: 'friction-1',
    missionId: 'intel-live-3c2c0c1e3d82',
    projectId: 'project-intel'
  });
  await journal.append({
    kind: 'tool', name: 'github_inspect_public_source', status: 'failed',
    input: { repository: 'Neuralwiz/nyaninja' }, output: { error: 'GITHUB_RATE_LIMITED' }
  });
  return journal;
}

test('external friction stays unverified until cited journal receipts match', async () => {
  const journal = await liveJournal();
  const receipt = journal.entries[0];
  const unmatched = verifyFrictionObservation({
    journal,
    observation: {
      schema: FRICTION_OBSERVATION_SCHEMA,
      missionId: 'intel-live-3c2c0c1e3d82',
      kind: 'stall',
      claim: 'Public GitHub inspection stalled after a rate limit.',
      citedReceipts: [{ id: receipt.id, hash: 'a'.repeat(64) }]
    }
  });
  assert.equal(unmatched.status, 'unverified');
  assert.equal(unmatched.grantsPermission, false);
  assert.equal(unmatched.changesApproval, false);

  const recorded = await recordFrictionObservation({
    journal,
    observerId: 'cursor-dev-agent',
    observation: {
      schema: FRICTION_OBSERVATION_SCHEMA,
      missionId: 'intel-live-3c2c0c1e3d82',
      kind: 'stall',
      claim: 'Public GitHub inspection stalled after a rate limit.',
      citedReceipts: [{ id: receipt.id, hash: receipt.hash }],
      observedCostUsd: 0.842545
    }
  });
  assert.equal(recorded.status, 'verified_against_journal');
  assert.equal(recorded.authority, 'signal-only');
  assert.equal(recorded.claimStatus, 'hypothesis');
  assert.equal(recorded.workMethod, false);
  assert.equal(recorded.untrustedUntilVerified, true);
  assert.equal(recorded.evidenceLayers.provenance, 'matched');
  assert.equal(recorded.evidenceLayers.causalEvidence, 'not_established');
  assert.equal(recorded.evidenceLayers.generalization, 'not_established');
  assert.equal(recorded.journalReceipt.id, 'r2');

  const replayCited = verifyFrictionObservation({
    journal,
    observation: {
      schema: FRICTION_OBSERVATION_SCHEMA,
      missionId: 'intel-live-3c2c0c1e3d82',
      kind: 'stall',
      claim: 'Public GitHub inspection stalled after a rate limit.',
      citedReceipts: [{
        id: journal.runId + ':' + receipt.seq + ':' + receipt.hash,
        receiptHash: receipt.hash
      }]
    }
  });
  assert.equal(replayCited.status, 'verified_against_journal');
  assert.equal(replayCited.matched[0].id, receipt.id);
});

test('matching a failed receipt does not prove an unrelated concrete claim', async () => {
  const journal = await liveJournal();
  const receipt = journal.entries[0];
  const mismatchedClaim = verifyFrictionObservation({
    journal,
    journalIntegrity: 'valid',
    observation: {
      schema: FRICTION_OBSERVATION_SCHEMA,
      missionId: 'intel-live-3c2c0c1e3d82',
      kind: 'stall',
      claim: 'GET /health is broken in production and must be rewritten.',
      citedReceipts: [{ id: receipt.id, hash: receipt.hash }]
    }
  });
  assert.equal(mismatchedClaim.status, 'verified_against_journal');
  assert.equal(mismatchedClaim.claimSupport, 'unsupported');
  assert.equal(mismatchedClaim.claimStatus, 'hypothesis');
  assert.equal(mismatchedClaim.workMethod, false);
  assert.equal(mismatchedClaim.evidenceLayers.semanticSupport, 'unsupported');
  assert.equal(mismatchedClaim.evidenceLayers.provenance, 'matched');
});

test('mirror packets stay signal-only and refuse a third hop', async () => {
  const journal = await liveJournal();
  const packet = createMirrorPacket({
    missionId: 'intel-live-3c2c0c1e3d82',
    journal,
    sourceSha: '792e0f40818c520eca863838090a3efb20e2b81c'
  });
  assert.equal(packet.authority, 'signal-only');
  assert.equal(packet.externalSend, false);
  assert.equal(packet.grantsPermission, false);
  assert.equal(packet.changesApproval, false);
  assert.equal(packet.failures[0].verified, false);
  assert.equal(packet.friction.length, 0);
  assert.equal(packet.failures[0].journalBound, true);
  assert.equal(packet.citableReceipts[0].id, journal.entries[0].id);
  assert.equal(packet.citableReceipts[0].hash, journal.entries[0].hash);
  assert.equal(packet.journalHeadHash, journal.entries[0].hash);
  const next = forwardMirrorPacket(packet, 'development-agent');
  assert.equal(next.hop, 1);
  const last = forwardMirrorPacket(next, 'owner-review');
  assert.equal(last.hop, 2);
  assert.equal(forwardMirrorPacket(last, 'external-review'), null);
  assert.equal(forwardMirrorPacket({ ...packet, grantsPermission: true }, 'development-agent'), null);
});

test('verified friction is counted in consolidation and can wake a frontier question', async () => {
  const journal = new RunJournal({
    runId: 'friction-2',
    missionId: 'intel-live-3c2c0c1e3d82',
    projectId: 'project-intel'
  });
  await journal.append({
    kind: 'tool', name: 'workspace_read', status: 'failed',
    input: { path: 'README.md' }, output: { error: 'WORKSPACE_READ_FAILED' }
  });
  const receipt = journal.entries[0];
  await recordFrictionObservation({
    journal,
    observerId: 'cursor-dev-agent',
    observation: {
      schema: FRICTION_OBSERVATION_SCHEMA,
      missionId: 'intel-live-3c2c0c1e3d82',
      kind: 'stall',
      claim: 'Workspace read stalled after a failed receipt.',
      citedReceipts: [{ id: receipt.id, hash: receipt.hash }]
    }
  });
  const consolidated = await consolidateMissionExperience({ journal });
  assert.equal(consolidated.summary.verifiedFrictionCount, 1);
  assert.equal(consolidated.summary.unverifiedFrictionCount, 0);
  assert.equal(consolidated.summary.strategyPromotions, 0);
  const pulse = await runMissionIntelligencePulse({
    journal,
    missionId: 'intel-live-3c2c0c1e3d82',
    projectId: 'project-intel'
  });
  assert.equal(pulse.status, 'completed');
  assert.equal(pulse.modelCalls, 0);
  assert.equal(pulse.promotionPerformed, false);
  assert.equal(pulse.nextQuestionId, 'friction-stall');
});

test('delegated grants can read a mirror packet and submit untrusted friction', async () => {
  const projectId = 'c'.repeat(32);
  const projectKey = 'b'.repeat(64);
  const runId = 'friction-run-1';
  const missionId = 'grant-mission';
  const rows = new Map();
  const store = {
    async append(key, value) {
      if (rows.has(key)) throw new Error('JOURNAL_APPEND_ONLY');
      rows.set(key, structuredClone(value));
    },
    async list(prefix) {
      return [...rows.entries()].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => structuredClone(value));
    }
  };
  const journal = new RunJournal({ runId, store, projectId, missionId });
  await journal.append({
    kind: 'tool', name: 'github_inspect_public_source', status: 'failed',
    input: { repository: 'Neuralwiz/nyaninja' }, output: { error: 'GITHUB_RATE_LIMITED' }
  });
  const memory = new Map();
  const durable = createDelegatedAgentGrantStore({
    storage: {
      kv: { get: key => memory.get(key), put: (key, value) => memory.set(key, structuredClone(value)) },
      transactionSync: fn => fn()
    }
  });
  const stub = {
    async authorizeProjectAccess({ projectKey: key }) { return { authorized: key === projectKey }; },
    mintDelegatedAgentGrant(input) { return durable.mint(input); },
    authorizeDelegatedAgentGrant(input) { return durable.authorize(input); },
    async getMission() { return { projectId, missionId, state: 'accepted' }; },
    async listMissionEvents() { return [{ type: 'mission.agent_run_started', payload: { runId } }]; },
    async listJournalEntries({ prefix }) { return store.list(prefix); },
    async appendJournalEntry({ key, value }) { return store.append(key, value); }
  };
  const env = {
    RECEIPT_SIGNING_KEY_CONFIGURED: true,
    XAI_API_KEY: 'xai-test-secret',
    REPAIR_COORDINATOR: { getByName() { return stub; } }
  };
  const readGrant = durable.mint({ projectId, scopes: ['mission.read'], budgetUsd: 0.1, ttlMs: 60_000 });
  const writeGrant = durable.mint({ projectId, scopes: ['chat', 'mission.read'], budgetUsd: 0.1, ttlMs: 60_000 });
  const mirrored = await handleRepairControlRequest(new Request(
    'https://repair.example/v1/projects/' + projectId + '/missions/' + missionId + '/mirror',
    { headers: { 'x-nyaninja-agent-grant': readGrant.token } }
  ), env);
  const mirrorBody = await mirrored.json();
  assert.equal(mirrored.status, 200);
  assert.equal(mirrorBody.packet.authority, 'signal-only');
  assert.equal(mirrorBody.packet.citableReceipts[0].hash, journal.entries[0].hash);

  const denied = await handleRepairControlRequest(new Request(
    'https://repair.example/v1/projects/' + projectId + '/missions/' + missionId + '/friction',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-nyaninja-agent-grant': readGrant.token },
      body: JSON.stringify({
        kind: 'stall',
        claim: 'Public GitHub inspection stalled after a rate limit.',
        citedReceipts: [{ id: 'r1', hash: journal.entries[0].hash }]
      })
    }
  ), env);
  assert.equal(denied.status, 403);

  const submitted = await handleRepairControlRequest(new Request(
    'https://repair.example/v1/projects/' + projectId + '/missions/' + missionId + '/friction',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-nyaninja-agent-grant': writeGrant.token },
      body: JSON.stringify({
        kind: 'stall',
        claim: 'Public GitHub inspection stalled after a rate limit.',
        citedReceipts: [{ id: 'r1', hash: 'a'.repeat(64) }]
      })
    }
  ), env);
  const submittedBody = await submitted.json();
  assert.equal(submitted.status, 200);
  assert.equal(submittedBody.observation.status, 'unverified');
  assert.equal(submittedBody.observation.grantsPermission, false);
  assert.equal(submittedBody.observation.changesApproval, false);

  const listed = await handleRepairControlRequest(new Request('https://repair.example/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  }), env);
  const tools = (await listed.json()).result.tools.map(tool => tool.name);
  assert.equal(tools.includes('nyaninja.mirror'), true);
  assert.equal(tools.includes('nyaninja.friction.submit'), true);
});
