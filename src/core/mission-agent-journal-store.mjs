import { createHash } from 'node:crypto';

const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const MESSAGE_PREFIX = 'mission-agent-message:';
const sha256 = value => createHash('sha256').update(value).digest('hex');
/**
 * Adapts the Agent Bus to the existing atomic Mission event journal.
 * No parallel KV namespace or second source of truth is introduced.
 */
export function createMissionJournalAgentMessageStore({ missionStore, resolveProjectId, resolveMissionId } = {}) {
  if (typeof missionStore?.getMission !== 'function' ||
      typeof missionStore?.append !== 'function' ||
      typeof missionStore?.listEvents !== 'function' || typeof resolveProjectId !== 'function' || typeof resolveMissionId !== 'function') {
    fail('MISSION_AGENT_JOURNAL_STORE_REQUIRED');
  }

  async function appendIfAbsent(key, record) {
    if (typeof key !== 'string' || !key.startsWith(MESSAGE_PREFIX) ||
        !isRecord(record) || record.schema !== 'nyaninja/mission-agent-message/v1') {
      fail('MISSION_AGENT_JOURNAL_APPEND_INVALID');
    }
    const expectedKey = MESSAGE_PREFIX + sha256(record.missionId) + ':' + sha256(record.messageId);
    if (key !== expectedKey) fail('MISSION_AGENT_JOURNAL_KEY_MISMATCH');
    const projectId = await resolveProjectId(record.missionId);
    if (typeof projectId !== 'string' || !projectId) fail('MISSION_AGENT_JOURNAL_PROJECT_UNRESOLVED');
    const mission = await missionStore.getMission({ projectId, missionId: record.missionId });
    if (!mission || mission.missionId !== record.missionId ||
        mission.planDigest !== record.planDigest) {
      fail('MISSION_AGENT_JOURNAL_MISSION_BINDING_INVALID');
    }
    const result = await missionStore.append({
      projectId: mission.projectId,
      missionId: record.missionId,
      type: 'mission.agent_message',
      actor: { kind: 'capability', id: record.fromAgentId },
      correlationId: record.correlationId,
      causationId: record.causationId,
      idempotencyKey: key,
      payload: { message: record }
    });
    const stored = result?.event?.payload?.message;
    if (!stored) fail('MISSION_AGENT_JOURNAL_APPEND_FAILED');
    return { inserted: result.created === true, existing: stored };
  }

  async function list(prefix) {
    if (typeof prefix !== 'string' || !prefix.startsWith(MESSAGE_PREFIX) ||
        !prefix.endsWith(':')) fail('MISSION_AGENT_JOURNAL_QUERY_INVALID');
    const missionDigest = prefix.slice(MESSAGE_PREFIX.length, -1);
    if (!/^[a-f0-9]{64}$/.test(missionDigest)) fail('MISSION_AGENT_JOURNAL_QUERY_INVALID');
    // Resolve only the requested Mission through the trusted resolver; never derive
    // project identity from untrusted message content.
    const missionId = await resolveMissionId?.(missionDigest);
    if (typeof missionId !== 'string' || !missionId) return [];
    if (sha256(missionId) !== missionDigest) fail('MISSION_AGENT_JOURNAL_MISSION_HASH_MISMATCH');
    const projectId = await resolveProjectId(missionId);
    if (typeof projectId !== 'string' || !projectId) return [];
    const mission = await missionStore.getMission({ projectId, missionId });
    if (!mission || mission.missionId !== missionId) return [];
    const events = await missionStore.listEvents({
      projectId: mission.projectId, missionId
    });
    if (!Array.isArray(events)) fail('MISSION_AGENT_JOURNAL_EVENTS_INVALID');
    return events.filter(event => event?.type === 'mission.agent_message')
      .map(event => event.payload?.message)
      .filter(message => isRecord(message) && message.schema === 'nyaninja/mission-agent-message/v1');
  }

  return Object.freeze({ appendIfAbsent, list });
}
