const GUARDED_ACTIONS = new Set(["click", "navigate"]);
const MAX_REMEMBERED_ACTIONS = 32;

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableValue(value[key])]));
  }
  return value;
}

function stableKey(value) {
  // Expectations describe verification, not the physical action being retried.
  const { expect, ...physicalAction } = value;
  return JSON.stringify(stableValue(physicalAction));
}

function observedProgress(changes) {
  if (!changes || typeof changes !== "object") return false;
  return ["url", "content", "target", "focus", "scroll", "game"].some(key => changes[key] === true) ||
    changes.visual === true;
}

/**
 * Mission-local circuit breaker for browser actions.
 *
 * A click/navigation that produced no observable effect is remembered even if the
 * agent tries unrelated no-op tools between attempts. Only independently observed
 * page progress clears the history, so a successful wait with no page change cannot
 * accidentally reset the breaker. The map is bounded to keep per-run memory constant.
 */
export function createBrowserStagnationGuard() {
  const noEffectActions = new Map();

  return Object.freeze({
    shouldBlock(action) {
      if (!GUARDED_ACTIONS.has(action?.type)) return false;
      return noEffectActions.has(stableKey(action));
    },
    record(action, status, changes = null) {
      if (observedProgress(changes)) {
        noEffectActions.clear();
        return;
      }
      if (!GUARDED_ACTIONS.has(action?.type) || status !== "no_effect") return;

      const key = stableKey(action);
      noEffectActions.delete(key);
      noEffectActions.set(key, true);
      while (noEffectActions.size > MAX_REMEMBERED_ACTIONS) {
        noEffectActions.delete(noEffectActions.keys().next().value);
      }
    },
    reset() {
      noEffectActions.clear();
    }
  });
}
