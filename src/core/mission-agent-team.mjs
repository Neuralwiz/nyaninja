import { createHash } from 'node:crypto';

const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const AGENT_ID = /^[a-z][a-z0-9_-]{1,63}$/;
const THREAD_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const TASK_ID = /^[a-z][a-z0-9_-]{0,63}$/;
const MESSAGE_KINDS = new Set(['proposal', 'question', 'evidence', 'challenge', 'handoff', 'decision', 'status']);
const sha256 = value => createHash('sha256').update(value).digest('hex');

function normalizeMessage(input, senderId, now, idempotencySeed, taskIdOverride = null) {
  const allowedFields = new Set(['action', 'toAgentId', 'threadId', 'kind', 'content', 'taskId', 'evidenceRefs']);
  if (!isRecord(input) || Object.keys(input).some(key => !allowedFields.has(key)) || !MESSAGE_KINDS.has(input.kind) ||
      typeof input.toAgentId !== 'string' || (input.toAgentId !== 'team' && !AGENT_ID.test(input.toAgentId)) ||
      typeof input.threadId !== 'string' || !THREAD_ID.test(input.threadId) ||
      typeof input.content !== 'string' || !input.content.trim() || input.content.length > 6000 ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(input.content) ||
      (input.taskId != null && (typeof input.taskId !== 'string' || !TASK_ID.test(input.taskId))) ||
      (input.evidenceRefs != null && (!Array.isArray(input.evidenceRefs) || input.evidenceRefs.length > 12 ||
        input.evidenceRefs.some(ref => typeof ref !== 'string' || !ref.trim() || ref.length > 240)))) {
    fail('MISSION_AGENT_MESSAGE_INVALID');
  }
  return Object.freeze({
    schema: 'nyaninja/mission-agent-message/v1',
    messageId: 'am_' + sha256(senderId + ':' + input.threadId + ':' + idempotencySeed).slice(0, 32),
    fromAgentId: senderId,
    toAgentId: input.toAgentId,
    threadId: input.threadId,
    kind: input.kind,
    content: input.content.trim(),
    ...((input.taskId ?? taskIdOverride) ? { taskId: input.taskId ?? taskIdOverride } : {}),
    evidenceRefs: Object.freeze([...(input.evidenceRefs ?? [])]),
    createdAt: now
  });
}

/**
 * Resolve task assignments only from the immutable, committed Mission plan. A registered bot profile alone
 * does not grant access to this Mission.
 */
function assignedWorkers(mission, agentId) {
  return (mission?.compiledPlan?.tasks ?? [])
    .filter(task => task?.worker?.id === agentId)
    .map(task => ({ taskId: task.id, version: task.worker.version }));
}

function assertMissionAssignment(mission, agentId, taskId = null) {
  if (agentId === 'operator') return null;
  const assignments = assignedWorkers(mission, agentId);
  if (!assignments.length) fail('MISSION_AGENT_NOT_ASSIGNED');
  if (taskId == null && assignments.length !== 1) fail('MISSION_AGENT_TASK_BINDING_REQUIRED');
  const assignment = taskId == null ? assignments[0] : assignments.find(item => item.taskId === taskId);
  if (!assignment) fail('MISSION_AGENT_TASK_NOT_ASSIGNED');
  return assignment;
}

/**
 * Mission-scoped agent-to-agent mailbox over the existing append-only Mission event log.
 * Agent identity is supplied by the trusted tool binding, never by model-authored input.
 * This is a communication primitive, not a second agent runtime or permission system.
 */
export function createMissionAgentMessageTool({
  coordinator, projectId, missionId, agentId, emit = () => {}, now = () => new Date().toISOString(),
  assertMissionRunFence = null
} = {}) {
  if (typeof coordinator?.getMission !== 'function' ||
      typeof coordinator?.appendMissionEvent !== 'function' ||
      typeof coordinator?.listEvents !== 'function') fail('MISSION_AGENT_TEAM_COORDINATOR_REQUIRED');
  if (typeof projectId !== 'string' || !projectId.trim() || projectId.length > 120 ||
      typeof missionId !== 'string' || !missionId.trim() || missionId.length > 128 ||
      !AGENT_ID.test(agentId ?? '')) fail('MISSION_AGENT_TEAM_IDENTITY_INVALID');
  if (typeof emit !== 'function' || typeof now !== 'function' ||
      (assertMissionRunFence !== null && typeof assertMissionRunFence !== 'function')) fail('MISSION_AGENT_TEAM_ADAPTER_INVALID');

  return Object.freeze({
    name: 'mission_agent_message',
    description: 'Send a structured message to another registered Mission agent or the whole team, or read the Mission team inbox. Messages are durable Mission events; this tool does not execute tasks or grant permissions.',
    risk: 'write',
    version: '1.0.0',
    capabilities: ['mission.journal.append', 'mission.journal.read'],
    effects: ['mission_journal_append'],
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['send', 'inbox'] },
        toAgentId: { type: 'string', maxLength: 64 },
        threadId: { type: 'string', maxLength: 128 },
        kind: { type: 'string', enum: [...MESSAGE_KINDS] },
        content: { type: 'string', maxLength: 6000 },
        taskId: { type: 'string', maxLength: 64 },
        evidenceRefs: { type: 'array', maxItems: 12, items: { type: 'string', maxLength: 240 } },
        afterSeq: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 100 }
      },
      required: ['action'],
      additionalProperties: false
    },
    execute: async (input, context = {}) => {
      const mission = await coordinator.getMission({ projectId, missionId });
      if (!mission) fail('MISSION_AGENT_TEAM_NOT_FOUND');
      if (input?.action === 'send') {
        if (typeof assertMissionRunFence === 'function') await assertMissionRunFence();
        if (mission.state === 'completed' || mission.state === 'failed' || mission.state === 'cancelled') {
          fail('MISSION_AGENT_TEAM_TERMINAL');
        }
        const timestamp = now();
        const idempotencyKey = typeof context.idempotencyKey === 'string' && context.idempotencyKey.trim()
          ? context.idempotencyKey : 'agent-message:' + sha256(agentId + ':' + timestamp + ':' + input.threadId);
        const taskId = input.taskId ?? context.taskId ?? null;
        const senderAssignment = assertMissionAssignment(mission, agentId, taskId);
        const message = normalizeMessage(input, agentId, timestamp, idempotencyKey, senderAssignment?.taskId ?? taskId);
        if (message.toAgentId !== 'team') {
          const recipientAssignments = assignedWorkers(mission, message.toAgentId);
          if (!recipientAssignments.length) fail('MISSION_AGENT_RECIPIENT_NOT_ASSIGNED');
          if (typeof coordinator.getBotProfile !== 'function') fail('MISSION_AGENT_REGISTRY_UNAVAILABLE');
          const versions = [...new Set(recipientAssignments.map(item => item.version))];
          if (versions.length !== 1) fail('MISSION_AGENT_RECIPIENT_VERSION_AMBIGUOUS');
          const recipient = await coordinator.getBotProfile({ id: message.toAgentId, version: versions[0] });
          if (!recipient || recipient.status === 'retired') fail('MISSION_AGENT_RECIPIENT_NOT_REGISTERED');
        }
        const result = await coordinator.appendMissionEvent({
          projectId, missionId, type: 'mission.agent_message_posted',
          actor: { kind: 'capability', id: agentId },
          correlationId: message.threadId,
          causationId: context.taskId ?? message.taskId ?? null,
          idempotencyKey,
          occurredAt: timestamp,
          payload: { message }
        });
        const receipt = {
          status: 'sent',
          messageId: message.messageId,
          eventSeq: result?.event?.seq ?? null,
          created: result?.created === true,
          threadId: message.threadId,
          toAgentId: message.toAgentId
        };
        await emit({ type: 'mission.agent_message_sent', status: 'observed', ...receipt });
        return receipt;
      }
      if (input?.action === 'inbox') {
        // The trusted worker wrapper binds the active task in context. Prefer an
        // explicit taskId only when supplied; assignment validation still fails
        // closed if neither binding exists for a multi-task agent.
        const taskId = input.taskId ?? context.taskId ?? null;
        assertMissionAssignment(mission, agentId, taskId);
        if (input.threadId != null && (typeof input.threadId !== 'string' || !THREAD_ID.test(input.threadId))) {
          fail('MISSION_AGENT_INBOX_QUERY_INVALID');
        }
        const limit = input.limit ?? 50;
        const afterSeq = input.afterSeq ?? 0;
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
            !Number.isSafeInteger(afterSeq) || afterSeq < 0) fail('MISSION_AGENT_INBOX_QUERY_INVALID');
        const events = await coordinator.listEvents({ projectId, missionId, limit: 500 });
        // listEvents is intentionally bounded to the newest 500 records. Never
        // silently pretend that an older cursor saw every message when history
        // has rolled out of that bounded window.
        const oldestSeq = events.length ? events[0].seq : null;
        if (events.length === 500 && Number.isSafeInteger(oldestSeq) && afterSeq < oldestSeq - 1) {
          return {
            status: 'cursor_expired',
            messages: [],
            nextAfterSeq: afterSeq,
            oldestAvailableSeq: oldestSeq
          };
        }
        const messages = events.filter(event => event.type === 'mission.agent_message_posted' &&
          Number.isSafeInteger(event.seq) && event.seq > afterSeq &&
          (event.payload?.message?.toAgentId === agentId || event.payload?.message?.toAgentId === 'team') &&
          (!input.threadId || event.payload?.message?.threadId === input.threadId))
          .slice(0, limit)
          .map(event => ({ ...event.payload.message, eventSeq: event.seq }));
        return { status: 'ok', messages, nextAfterSeq: messages.at(-1)?.eventSeq ?? afterSeq };
      }
      fail('MISSION_AGENT_MESSAGE_ACTION_INVALID');
    }
  });
}
