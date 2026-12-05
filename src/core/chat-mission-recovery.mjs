/**
 * Determine whether a durable chat mission is safe to start, resume or block.
 * Reuse the original run ID for an interrupted logical turn so durable tool
 * idempotency can replay completed work and quarantine ambiguous outcomes.
 */
export function resolveChatMissionRecovery(events, message) {
  const runStates = new Map();
  let latestUserMessage = null;
  let latestUserSeq = -1;
  for (const event of Array.isArray(events) ? events : []) {
    if ((event?.type === 'mission.accepted' || event?.type === 'mission.message_received') &&
        Number.isSafeInteger(event.seq)) latestUserSeq = event.seq;
    if (Number.isSafeInteger(event?.seq) && event.seq <= latestUserSeq) continue;
    const runId = event?.payload?.runId ?? event?.causationId ?? null;
    if (event?.type === 'mission.accepted' && typeof event.payload?.goal === 'string') {
      latestUserMessage = event.payload.goal;
    } else if (event?.type === 'mission.message_received' && typeof event.payload?.message === 'string') {
      latestUserMessage = event.payload.message;
    } else if (event?.type === 'mission.agent_run_started' && typeof runId === 'string' && runId) {
      runStates.set(runId, 'running');
    } else if (event?.type === 'mission.agent_run_completed' && typeof runId === 'string' && runId) {
      runStates.set(runId, typeof event.payload?.status === 'string' ? event.payload.status : 'unknown');
    }
  }
  const resumable = [...runStates].filter(([, status]) =>
    status === 'running' || status === 'failed' || status === 'cancelled'
  );
  if (resumable.length === 0) return { status: 'fresh', runId: null };
  if (resumable.length !== 1) return { status: 'blocked', reason: 'MISSION_MULTIPLE_INTERRUPTED_RUNS' };
  if (latestUserMessage !== message) return { status: 'blocked', reason: 'MISSION_RECOVERY_REQUIRED' };
  return { status: 'resume', runId: resumable[0][0] };
}
