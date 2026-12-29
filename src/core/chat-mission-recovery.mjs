/**
 * Determine whether a durable chat mission is safe to start, resume or block.
 * Reuse the original run ID for an interrupted logical turn so durable tool
 * idempotency can replay completed work and quarantine ambiguous outcomes.
 */
const PAUSE_REASONS = new Set([
  'COST_CEILING_EXCEEDED',
  'ZERO_CREDITS',
  'XAI_CREDITS_EXHAUSTED',
  'RUN_TIME_BUDGET',
  'MODEL_TIMEOUT',
  'STEP_BUDGET',
  'TOOL_CALL_BUDGET'
]);

function isPauseReason(value) {
  return typeof value === 'string' && PAUSE_REASONS.has(value);
}

export function resolveChatMissionRecovery(events, message, { continuation = false } = {}) {
  const rows = Array.isArray(events) ? events : [];
  const runStates = new Map();
  const responseRuns = new Set();
  const pauseRuns = new Set();
  let latestUserMessage = null;
  let latestUserSeq = -1;
  let latestUserIndex = -1;

  // Find the latest user turn first, then consider only run events belonging
  // to that turn. Older failed runs must not poison a later completed turn.
  for (let index = 0; index < rows.length; index++) {
    const event = rows[index];
    if (event?.type === 'mission.accepted' && typeof event.payload?.goal === 'string') {
      latestUserMessage = event.payload.goal;
      latestUserIndex = index;
      latestUserSeq = Number.isSafeInteger(event.seq) ? event.seq : -1;
    } else if (event?.type === 'mission.message_received' &&
      event.actor?.id !== 'studio-handoff' && event.actor?.id !== 'studio-owner-decision' &&
      typeof event.payload?.message === 'string') {
      latestUserMessage = event.payload.message;
      latestUserIndex = index;
      latestUserSeq = Number.isSafeInteger(event.seq) ? event.seq : -1;
    }
  }

  for (let index = 0; index < rows.length; index++) {
    const event = rows[index];
    if (Number.isSafeInteger(event?.seq) && Number.isSafeInteger(latestUserSeq) && latestUserSeq >= 0
      ? event.seq <= latestUserSeq : index <= latestUserIndex) continue;
    const runId = event?.payload?.runId ?? event?.causationId ?? null;
    if (event?.type === 'mission.agent_run_started' && typeof runId === 'string' && runId) {
      runStates.set(runId, 'running');
    } else if (event?.type === 'mission.agent_run_completed' && typeof runId === 'string' && runId) {
      runStates.set(runId, typeof event.payload?.status === 'string' ? event.payload.status : 'unknown');
      if (isPauseReason(event.payload?.reason)) pauseRuns.add(runId);
    } else if (event?.type === 'mission.assistant_response' && typeof runId === 'string' && runId) {
      responseRuns.add(runId);
      if (isPauseReason(event.payload?.reason)) pauseRuns.add(runId);
    }
  }

  // Only an explicit, persisted completed response closes a run. Unknown,
  // not_run, timed-out, or future status values must never silently become a
  // fresh turn: doing so could duplicate a tool whose outcome is ambiguous.
  const unknown = [...runStates].filter(([runId, status]) =>
    !['running', 'failed', 'cancelled', 'completed', 'completed_with_caveat', 'blocked', 'awaiting_approval', 'awaiting_input'].includes(status)
  );
  if (unknown.length) return { status: 'blocked', reason: 'MISSION_RUN_OUTCOME_UNKNOWN' };

  const resumable = [...runStates].filter(([runId, status]) =>
    status === 'running' || status === 'failed' || status === 'cancelled' ||
    (status === 'blocked' && pauseRuns.has(runId)) ||
    (['completed', 'completed_with_caveat', 'blocked', 'awaiting_approval', 'awaiting_input'].includes(status) && !responseRuns.has(runId))
  );
  if (resumable.length === 0) {
    // A finished answer with remaining work is persisted as completed_with_caveat.
    // Ordinary follow-up questions stay fresh; an explicit continuation resumes
    // the same run so the checkpoint, journal and original goal stay bound.
    if (continuation) {
      const unfinished = [...runStates].filter(([runId, status]) =>
        ['completed_with_caveat', 'blocked'].includes(status) && responseRuns.has(runId)
      );
      if (unfinished.length === 1) return { status: 'resume', runId: unfinished[0][0], continuation: true };
      if (unfinished.length > 1) return { status: 'blocked', reason: 'MISSION_MULTIPLE_INTERRUPTED_RUNS' };
    }
    return { status: 'fresh', runId: null };
  }
  if (resumable.length !== 1) return { status: 'blocked', reason: 'MISSION_MULTIPLE_INTERRUPTED_RUNS' };
  const [pausedRunId] = resumable[0];
  const pausedSettled = pauseRuns.has(pausedRunId) && responseRuns.has(pausedRunId);
  if (latestUserMessage !== message && !continuation) {
    // A settled pause already delivered an owner-facing answer. A new owner
    // message starts a fresh turn; continue/same-message still resumes. Unknown
    // outcomes stay fail-closed above. Durable journal state is not discarded.
    if (pausedSettled) return { status: 'fresh', runId: null, pausedRunId, previousTurn: 'paused' };
    return { status: 'blocked', reason: 'MISSION_RECOVERY_REQUIRED' };
  }
  return { status: 'resume', runId: pausedRunId, ...(continuation ? { continuation: true } : {}) };
}
