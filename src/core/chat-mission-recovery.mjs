/**
 * Determine whether a durable chat mission is safe to start, resume or block.
 * Reuse the original run ID only for the exact interrupted user message so the
 * agent's durable idempotency keys reconcile prior tool side effects.
 */
export function resolveChatMissionRecovery(events, message) {
  const started = new Set();
  const completed = new Set();
  let latestUserMessage = null;
  for (const event of Array.isArray(events) ? events : []) {
    const runId = event?.payload?.runId ?? event?.causationId ?? null;
    if (event?.type === 'mission.accepted' && typeof event.payload?.goal === 'string') {
      latestUserMessage = event.payload.goal;
    } else if (event?.type === 'mission.message_received' && typeof event.payload?.message === 'string') {
      latestUserMessage = event.payload.message;
    } else if (event?.type === 'mission.agent_run_started' && typeof runId === 'string' && runId) {
      started.add(runId);
    } else if (event?.type === 'mission.agent_run_completed' && typeof runId === 'string' && runId) {
      completed.add(runId);
    }
  }
  const incomplete = [...started].filter(runId => !completed.has(runId));
  if (incomplete.length === 0) return { status: 'fresh', runId: null };
  if (incomplete.length !== 1) return { status: 'blocked', reason: 'MISSION_MULTIPLE_INTERRUPTED_RUNS' };
  if (latestUserMessage !== message) return { status: 'blocked', reason: 'MISSION_RECOVERY_REQUIRED' };
  return { status: 'resume', runId: incomplete[0] };
}
