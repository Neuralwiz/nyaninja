const GUARDED_ACTIONS = new Set(["click", "navigate"]);

function stableKey(value) {
  return JSON.stringify(value, Object.keys(value || {}).sort());
}

/**
 * Prevents an identical click/navigation from being sent to Browser Run again
 * immediately after it returned no_effect. This is deliberately per-run and
 * local: it adds no model call, network call, or persistent state.
 */
export function createBrowserStagnationGuard() {
  let previousKey = null;
  let previousNoEffect = false;

  return Object.freeze({
    shouldBlock(action) {
      if (!GUARDED_ACTIONS.has(action?.type)) return false;
      return previousNoEffect && previousKey === stableKey(action);
    },
    record(action, status) {
      if (!GUARDED_ACTIONS.has(action?.type)) {
        previousKey = null;
        previousNoEffect = false;
        return;
      }
      previousKey = stableKey(action);
      previousNoEffect = status === "no_effect";
    },
    reset() {
      previousKey = null;
      previousNoEffect = false;
    }
  });
}
