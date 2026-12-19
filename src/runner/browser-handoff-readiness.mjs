const REASONS = new Set([
  'BROWSER_EXECUTION_NOT_CONFIGURED',
  'DURABLE_MISSION_STORE_NOT_CONFIGURED',
  'MISSION_CONTEXT_UNAVAILABLE',
  'MISSION_EVENT_STORE_UNAVAILABLE'
]);

/** Resolve whether this exact chat run can safely pause and resume a browser handoff. */
export function resolveBrowserHandoffReadiness({ executionAgent, projectCoordinator, missionId } = {}) {
  if (!executionAgent || typeof executionAgent.executeBrowserScoped !== 'function' ||
      typeof executionAgent.getBrowserLiveView !== 'function') {
    return { available: false, reason: 'BROWSER_EXECUTION_NOT_CONFIGURED' };
  }
  if (!projectCoordinator) return { available: false, reason: 'DURABLE_MISSION_STORE_NOT_CONFIGURED' };
  if (typeof missionId !== 'string' || !missionId.trim()) {
    return { available: false, reason: 'MISSION_CONTEXT_UNAVAILABLE' };
  }
  if (typeof projectCoordinator.listMissionEvents !== 'function' ||
      typeof projectCoordinator.getMission !== 'function' ||
      typeof projectCoordinator.appendMissionEvent !== 'function') {
    return { available: false, reason: 'MISSION_EVENT_STORE_UNAVAILABLE' };
  }
  return { available: true, reason: null };
}

/** Model guidance is derived from trusted runtime state, never from the owner's prompt. */
export function browserHandoffRuntimeGuidance(readiness) {
  if (readiness?.available === true) {
    return 'BROWSER HANDOFF READINESS: AVAILABLE in this run. Use browser_handoff only after the active browser session has been observed. Never claim that a link was opened or that the owner is waiting until the tool emits the browser.handoff event and returns its actual result. After release, resume the same Mission and inspect the same browser session.';
  }
  const reason = REASONS.has(readiness?.reason) ? readiness.reason : 'BROWSER_HANDOFF_READINESS_UNKNOWN';
  return 'BROWSER HANDOFF READINESS: UNAVAILABLE in this run (' + reason + '). Do not offer, promise, simulate or claim a Live View handoff. Do not provide manual dashboard click-by-click instructions as a substitute for the delegated task, and do not ask the owner to perform the work manually. Explain briefly that this run cannot securely pause and resume an authenticated browser session, identify the blocker code above, and stop before claiming any action was started. Never invent a Live View URL or imply that a browser is waiting.';
}
