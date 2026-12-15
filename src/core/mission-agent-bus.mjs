import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const AGENT_ID = /^[a-z][a-z0-9_-]{1,63}$/;
const MESSAGE_TYPES = new Set([
  'task.proposed', 'task.assigned', 'agent.started', 'agent.finding',
  'agent.question', 'agent.challenge', 'agent.handoff', 'agent.blocked',
  'agent.result', 'agent.review', 'agent.disagreement', 'agent.consensus'
]);
const MAX_MESSAGE_BYTES = 16 * 1024;
const MAX_PAGE_SIZE = 100;

const sha256 = value => createHash('sha256').update(value).digest('hex');

function validateIdentity(value, code = 'MISSION_AGENT_MESSAGE_INVALID') {
  if (!isRecord(value) || typeof value.projectId !== 'string' || !/^[a-f0-9]{32}$/.test(value.projectId) ||\n      typeof value.missionId !== 'string' || !ID.test(value.missionId) ||
      typeof value.planDigest !== 'string' || !HASH.test(value.planDigest) ||
      typeof value.messageId !== 'string' || !ID.test(value.messageId) ||
      typeof value.fromAgentId !== 'string' || !AGENT_ID.test(value.fromAgentId) ||
      typeof value.toAgentId !== 'string' || !(value.toAgentId === '*' || AGENT_ID.test(value.toAgentId)) ||
      !MESSAGE_TYPES.has(value.type) ||\n      typeof value.taskId !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(value.taskId) ||\n      typeof value.claimId !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(value.claimId) ||\n      !isRecord(value.missionFence) || value.missionFence.missionId !== value.missionId ||\n      typeof value.missionFence.runId !== 'string' || typeof value.missionFence.attemptId !== 'string' ||\n      !Number.isSafeInteger(value.missionFence.generation) || value.missionFence.generation < 1) fail(code);
}

function boundedPayload(payload) {
  if (!isRecord(payload)) fail('MISSION_AGENT_MESSAGE_PAYLOAD_INVALID');
  let encoded;
  try { encoded = canonicalJson(payload); } catch { fail('MISSION_AGENT_MESSAGE_PAYLOAD_INVALID'); }
  if (new TextEncoder().encode(encoded).byteLength > MAX_MESSAGE_BYTES) fail('MISSION_AGENT_MESSAGE_TOO_LARGE');
  return JSON.parse(encoded);
}

/**
 * Mission-scoped, durable agent messaging.
 *
 * The adapter is responsible for atomic append-if-absent and ordered reads in
 * the durable Mission store. This module deliberately does not create its own
 * queue, runtime, permissions, or competing source of truth.
 */
export function createMissionAgentBus({
  store, authorizeSend, authorizeRead, now = () => new Date()
} = {}) {
  if (typeof store?.appendIfAbsent !== 'function' || typeof store?.list !== 'function') {
    fail('MISSION_AGENT_BUS_STORE_REQUIRED');
  }
  if (typeof authorizeSend !== 'function' || typeof authorizeRead !== 'function') {
    fail('MISSION_AGENT_BUS_AUTHORIZERS_REQUIRED');
  }
  async function send(input) {
    validateIdentity(input);
    const payload = boundedPayload(input.payload);
    if (input.fromAgentId === input.toAgentId) fail('MISSION_AGENT_MESSAGE_SELF_ROUTE');
    const authorization = await authorizeSend({
      missionId: input.missionId, planDigest: input.planDigest,
      fromAgentId: input.fromAgentId, toAgentId: input.toAgentId,
      type: input.type
    });
    if (authorization?.allowed !== true) fail('MISSION_AGENT_MESSAGE_SEND_DENIED');

    const createdAt = now();
    const timestamp = createdAt instanceof Date ? createdAt.toISOString() : new Date(createdAt).toISOString();
    if (!Number.isFinite(Date.parse(timestamp))) fail('MISSION_AGENT_MESSAGE_CLOCK_INVALID');
    const body = {
      schema: 'nyaninja/mission-agent-message/v1',
      missionId: input.missionId, planDigest: input.planDigest,
      messageId: input.messageId, fromAgentId: input.fromAgentId,
      toAgentId: input.toAgentId, type: input.type,
      correlationId: input.correlationId ?? input.messageId,
      causationId: input.causationId ?? null,
      taskId: input.taskId ?? null,
      createdAt: timestamp, payload
    };
    if (typeof body.correlationId !== 'string' || !ID.test(body.correlationId) ||
        (body.causationId !== null && (typeof body.causationId !== 'string' || !ID.test(body.causationId))) ||
        (body.taskId !== null && (typeof body.taskId !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(body.taskId)))) {
      fail('MISSION_AGENT_MESSAGE_LINEAGE_INVALID');
    }
    const messageDigest = sha256(canonicalJson(body));
    const record = Object.freeze({ ...body, messageDigest });
    const key = `mission-agent-message:${sha256(input.missionId)}:${sha256(input.messageId)}`;
    const result = await store.appendIfAbsent(key, record, { projectId: input.projectId });
    if (result?.inserted === true) return { status: 'sent', message: record };
    if (result?.existing?.messageDigest === messageDigest) {
      return { status: 'duplicate', message: result.existing };
    }
    fail('MISSION_AGENT_MESSAGE_IDEMPOTENCY_CONFLICT');
  }

  async function list({ projectId, missionId, planDigest, agentId, taskId, claimId, missionFence, after = null, limit = 50 } = {}) {
    if (typeof projectId !== 'string' || !/^[a-f0-9]{32}$/.test(projectId) ||\n        typeof taskId !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(taskId) ||\n        typeof claimId !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(claimId) ||\n        !isRecord(missionFence) || missionFence.missionId !== missionId ||\n        typeof missionFence.runId !== 'string' || typeof missionFence.attemptId !== 'string' ||\n        !Number.isSafeInteger(missionFence.generation) || missionFence.generation < 1 ||\n        typeof missionId !== 'string' || !ID.test(missionId) ||
        typeof planDigest !== 'string' || !HASH.test(planDigest) ||
        typeof agentId !== 'string' || !AGENT_ID.test(agentId) ||
        (after !== null && (typeof after !== 'string' || !ID.test(after))) ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
      fail('MISSION_AGENT_MESSAGE_QUERY_INVALID');
    }
    const authorization = await authorizeRead({ projectId, missionId, planDigest, agentId, taskId, claimId, missionFence });
    if (authorization?.allowed !== true) fail('MISSION_AGENT_MESSAGE_READ_DENIED');
    const rows = await store.list(`mission-agent-message:${sha256(missionId)}:`, { projectId, missionId });
    if (!Array.isArray(rows)) fail('MISSION_AGENT_MESSAGE_STORE_INVALID');
    const visible = rows.filter(row => row?.schema === 'nyaninja/mission-agent-message/v1' &&
      row.missionId === missionId && row.planDigest === planDigest &&
      (row.toAgentId === '*' || row.toAgentId === agentId || row.fromAgentId === agentId));
    for (const row of visible) {
      const { messageDigest, ...body } = row;
      if (typeof messageDigest !== 'string' || sha256(canonicalJson(body)) !== messageDigest) {
        fail('MISSION_AGENT_MESSAGE_INTEGRITY_FAILED');
      }
    }
    const cursorIndex = after === null ? -1 : visible.findIndex(row => row.messageId === after);
    if (after !== null && cursorIndex < 0) fail('MISSION_AGENT_MESSAGE_CURSOR_INVALID');
    const start = cursorIndex + 1;
    const page = visible.slice(Math.max(0, start), Math.max(0, start) + limit);
    return {
      messages: page,
      nextCursor: page.length === limit ? page.at(-1).messageId : null
    };
  }

  return Object.freeze({ send, list });
}

/** Small deterministic adapter for unit tests; production must use Mission DO storage. */
export function memoryMissionAgentMessageStore() {
  const rows = new Map();
  return Object.freeze({
    async appendIfAbsent(key, value) {
      if (rows.has(key)) return { inserted: false, existing: structuredClone(rows.get(key)) };
      rows.set(key, structuredClone(value));
      return { inserted: true };
    },
    async list(prefix) {
      return [...rows.entries()].filter(([key]) => key.startsWith(prefix))
        .map(([, value]) => structuredClone(value));
    }
  });
}
