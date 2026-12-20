// Pure session transition contract. Persistence, authentication and host enforcement
// belong to the existing execution runtime; this module performs no I/O.
const modes = new Set(['headless', 'desktop', 'game']);
const digest = /^[a-f0-9]{64}$/;
const id = /^[a-zA-Z0-9_-]{1,128}$/;
const validTime = n => Number.isSafeInteger(n) && n >= 0;
const requireThat = (ok, code) => { if (!ok) throw new Error(code); };
export function createComputeSession({ sessionId, projectId, artifactSha256, mode, now, maxDurationMs = 300000 }) {
  requireThat(id.test(sessionId ?? '') && id.test(projectId ?? ''), 'COMPUTE_ID_INVALID');
  requireThat(digest.test(artifactSha256 ?? '') && modes.has(mode), 'COMPUTE_ARTIFACT_INVALID');
  requireThat(validTime(now) && Number.isSafeInteger(maxDurationMs) && maxDurationMs > 0 && maxDurationMs <= 3600000 && validTime(now + maxDurationMs), 'COMPUTE_BUDGET_INVALID');
  return { sessionId, projectId, artifactSha256, mode, status: 'pending', epoch: 0, sequence: 0, expiresAt: now + maxDurationMs, updatedAt: now, controller: null };
}
export function transitionComputeSession(state, event, now) {
  requireThat(validTime(now) && now >= state.updatedAt, 'COMPUTE_CLOCK_INVALID');
  if (state.status === 'stopped') return state;
  if (now >= state.expiresAt || event.type === 'stop') return { ...state, status: 'stopped', controller: null, epoch: state.epoch + 1, sequence: 0, updatedAt: now };
  if (event.type === 'ready') {
    requireThat(state.status === 'pending' && event.artifactSha256 === state.artifactSha256, 'COMPUTE_READY_INVALID');
    return { ...state, status: 'ready', updatedAt: now };
  }
  requireThat(state.status === 'ready', 'COMPUTE_NOT_READY');
  if (event.type === 'handover') {
    requireThat(['owner', 'agent', null].includes(event.controller), 'COMPUTE_CONTROLLER_INVALID');
    return { ...state, controller: event.controller, epoch: state.epoch + 1, sequence: 0, updatedAt: now };
  }
  if (event.type === 'input') {
    requireThat(state.controller !== null && event.controller === state.controller && event.epoch === state.epoch, 'COMPUTE_STALE_LEASE');
    requireThat(Number.isSafeInteger(event.sequence) && event.sequence === state.sequence + 1, 'COMPUTE_INPUT_SEQUENCE');
    return { ...state, sequence: event.sequence, updatedAt: now };
  }
  throw new Error('COMPUTE_EVENT_INVALID');
}
