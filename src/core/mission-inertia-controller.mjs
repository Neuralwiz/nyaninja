import { createHash } from 'node:crypto';

export const MISSION_INERTIA_SCHEMA = 'nyaninja/mission-inertia/v1';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const safeId = (value, max = 96) => typeof value === 'string' && value.length > 0 && value.length <= max && /^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(value);
const DEFAULTS = Object.freeze({ windowMs: 180000, halfLifeMs: 120000, deepThreshold: 1, freezeThreshold: 3, freezeDurationMs: 120000, maxHistory: 256, maxFrozen: 64 });

/** Checkpoint-safe inertia controller. It learns only from deterministic progress transitions;
 * it never grants permissions, suppresses authorization checks or treats model claims as evidence. */
export function createMissionInertiaController(state = null, config = {}) {
  const cfg = { ...DEFAULTS, ...config };
  for (const key of ['windowMs', 'halfLifeMs', 'freezeDurationMs', 'maxHistory', 'maxFrozen']) {
    if (!Number.isSafeInteger(cfg[key]) || cfg[key] < 1) throw new Error('MISSION_INERTIA_CONFIG_INVALID');
  }
  for (const key of ['deepThreshold', 'freezeThreshold']) {
    if (typeof cfg[key] !== 'number' || !Number.isFinite(cfg[key]) || cfg[key] <= 0) throw new Error('MISSION_INERTIA_CONFIG_INVALID');
  }
  if (cfg.freezeThreshold <= cfg.deepThreshold) throw new Error('MISSION_INERTIA_CONFIG_INVALID');
  const compatible = isRecord(state) && state.schema === MISSION_INERTIA_SCHEMA;
  const history = (compatible && Array.isArray(state.history) ? state.history : []).filter(item =>
    isRecord(item) && /^[a-f0-9]{64}$/.test(item.fingerprint ?? '') &&
    /^[a-f0-9]{64}$/.test(item.actionFingerprint ?? '') &&
    safeId(item.key, 512) && safeId(item.tool) && safeId(item.failure, 64) &&
    Number.isSafeInteger(item.tsMs) && item.tsMs > 0 &&
    typeof item.weight === 'number' && Number.isFinite(item.weight) && item.weight > 0
  ).slice(-cfg.maxHistory);
  const frozen = new Map((compatible && Array.isArray(state.frozen) ? state.frozen : []).filter(item =>
    isRecord(item) && safeId(item.key, 512) && /^[a-f0-9]{64}$/.test(item.fingerprint ?? '') &&
    /^[a-f0-9]{64}$/.test(item.actionFingerprint ?? '') &&
    safeId(item.tool) && safeId(item.failure, 64) && Number.isSafeInteger(item.untilMs) && item.untilMs > 0
  ).slice(-cfg.maxFrozen).map(item => [item.key, { ...item }]));
  const scopeOf = value => typeof value === 'string' && value.length > 0 && value.length <= 240 ? value : '';
  // A bounded, checkpointed sequence of executed non-progress transitions.
  const recent = (compatible && Array.isArray(state.recent) ? state.recent : [])
    .filter(entry => isRecord(entry) && typeof entry.scope === 'string' &&
      entry.scope.length <= 240 && /^[a-f0-9]{64}$/.test(entry.key ?? '') &&
      Number.isSafeInteger(entry.tsMs) && entry.tsMs > 0).slice(-16);
  const actionKeyFor = (tool, actionFingerprint) => tool + ':' + actionFingerprint;
  const keyFor = (tool, actionFingerprint, failure, scope = '') =>
    actionKeyFor(tool, actionFingerprint) + ':' + failure + (scope ? ':' + scope : '');
  const fallbackActionFingerprint = tool => sha256('nyaninja:mission-inertia-action:v1:' + tool);
  const inertiaFor = (key, nowMs) => {
    let score = 0;
    for (const item of history) {
      if (item.key !== key) continue;
      const age = nowMs - item.tsMs;
      if (age < 0 || age > cfg.windowMs) continue;
      score += item.weight * Math.pow(0.5, age / cfg.halfLifeMs);
    }
    return Number(score.toFixed(4));
  };
  const observe = ({ transitions = [], nowMs = Date.now() } = {}) => {
    if (!Number.isSafeInteger(nowMs) || nowMs < 1) throw new Error('MISSION_INERTIA_TIME_INVALID');
    for (const [key, item] of frozen) if (nowMs >= item.untilMs) frozen.delete(key);
    const decisions = [];
    for (const item of (Array.isArray(transitions) ? transitions : []).slice(0, 24)) {
      if (!isRecord(item) || !safeId(item.tool) ||
          !['RESOLVED', 'SHIFTED', 'PROGRESSED', 'STAGNATED', 'REGRESSED'].includes(item.transition)) continue;
      const failure = safeId(item.failure, 64) ? item.failure : 'NO_NEW_EVIDENCE';
      const actionFingerprint = /^[a-f0-9]{64}$/.test(item.actionFingerprint ?? '')
        ? item.actionFingerprint : fallbackActionFingerprint(item.tool);
      const scope = scopeOf(item.scope);
      const key = keyFor(item.tool, actionFingerprint, failure, scope);
      const fingerprint = /^[a-f0-9]{64}$/.test(item.fingerprint ?? '')
        ? item.fingerprint : sha256('nyaninja:mission-inertia-failure:v1:' + key);
      const priorFreeze = frozen.get(key);
      const madeProgress = item.transition === 'RESOLVED' || item.transition === 'PROGRESSED';
      if (madeProgress) {
        for (let i = recent.length - 1; i >= 0; i--) if (recent[i].scope === scope) recent.splice(i, 1);
      } else if (scope) {
        recent.push({ scope, key: sha256(key), tsMs: nowMs });
        while (recent.length > 16) recent.shift();
      }
      const sequence = recent.filter(entry => entry.scope === scope &&
        nowMs >= entry.tsMs && nowMs - entry.tsMs <= cfg.windowMs).slice(-4).map(entry => entry.key);
      const oscillation = Boolean(scope && sequence.length === 4 &&
        sequence[0] === sequence[2] && sequence[1] === sequence[3] && sequence[0] !== sequence[1]);
      if (item.transition === 'RESOLVED') {
        // A successful recheck closes the entire failure streak for this
        // exact action, including earlier codes and expired freezes.
        const matches = entry => entry.tool === item.tool && entry.actionFingerprint === actionFingerprint;
        for (const entry of frozen.values()) {
          if (!matches(entry)) continue;
          frozen.delete(entry.key);
          decisions.push({ tool: item.tool, failure: entry.failure, fingerprint: entry.fingerprint,
            actionFingerprint, strategyId: entry.key, inertia: inertiaFor(entry.key, nowMs),
            posture: 'resumed', directive: 'RESUME_STRATEGY', allowed: true, frozenUntilMs: null,
            reason: 'new_verified_progress_cleared_strategy_freeze' });
        }
        for (let i = history.length - 1; i >= 0; i--) if (matches(history[i])) history.splice(i, 1);
        continue;
      }
      if (item.transition === 'PROGRESSED') continue;
      const weight = item.transition === 'REGRESSED' ? 1.5 : item.transition === 'SHIFTED' ? 0.5 : 1;
      history.push({ key, fingerprint, actionFingerprint, tool: item.tool, failure, tsMs: nowMs, weight, transition: item.transition, ...(scope ? { scope } : {}) });
      while (history.length > cfg.maxHistory) history.shift();
      const inertia = inertiaFor(key, nowMs);
      if (priorFreeze && nowMs < priorFreeze.untilMs) {
        decisions.push({ tool: item.tool, failure, fingerprint, actionFingerprint, strategyId: key, inertia,
          posture: 'freeze_and_isolate', directive: 'HOLD_AND_ESCALATE', allowed: false,
          frozenUntilMs: priorFreeze.untilMs, reason: 'strategy_remains_frozen_after_repeated_failure' });
      } else if (inertia >= cfg.freezeThreshold) {
        const untilMs = nowMs + cfg.freezeDurationMs;
        frozen.set(key, { key, fingerprint, actionFingerprint, tool: item.tool, failure, untilMs, ...(scope ? { scope } : {}) });
        while (frozen.size > cfg.maxFrozen) frozen.delete(frozen.keys().next().value);
        decisions.push({ tool: item.tool, failure, fingerprint, actionFingerprint, strategyId: key, inertia,
          posture: 'freeze_and_isolate', directive: 'HOLD_AND_ESCALATE', allowed: false,
          frozenUntilMs: untilMs, reason: 'inertia_reached_freeze_threshold' });
      } else if (inertia >= cfg.deepThreshold || item.transition === 'SHIFTED' || oscillation) {
        decisions.push({ tool: item.tool, failure, fingerprint, actionFingerprint, strategyId: key, inertia,
          posture: 'dig_deeper_same_root', directive: 'ALTERNATIVE_PROBE', allowed: true,
          frozenUntilMs: null, reason: oscillation ? 'oscillation_requires_a_distinct_probe' : 'inertia_requires_a_distinct_probe' });
      } else {
        decisions.push({ tool: item.tool, failure, fingerprint, actionFingerprint, strategyId: key, inertia,
          posture: 'probe_once', directive: 'TRY_PATCH', allowed: true,
          frozenUntilMs: null, reason: 'below_deep_threshold' });
      }
    }
    return decisions;
  };
  return Object.freeze({
    observe,
    getActionFreeze(tool, actionFingerprint, nowMs = Date.now(), scope = '') {
      if (!safeId(tool) || !/^[a-f0-9]{64}$/.test(actionFingerprint ?? '') || !Number.isSafeInteger(nowMs)) return null;
      const currentScope = scopeOf(scope);
      const item = [...frozen.values()].find(entry =>
        entry.tool === tool && entry.actionFingerprint === actionFingerprint && nowMs < entry.untilMs &&
        (!entry.scope || !currentScope || entry.scope === currentScope));
      return item ? { ...item } : null;
    },
    isFrozen(tool, failure = 'NO_NEW_EVIDENCE', nowMs = Date.now(), actionFingerprint = null, scope = '') {
      const action = /^[a-f0-9]{64}$/.test(actionFingerprint ?? '') ? actionFingerprint : fallbackActionFingerprint(tool);
      const currentScope = scopeOf(scope);
      const item = frozen.get(keyFor(tool, action, failure, currentScope)) ??
        [...frozen.values()].find(entry =>
          entry.tool === tool && entry.actionFingerprint === action && entry.failure === failure &&
          nowMs < entry.untilMs && (!entry.scope || !currentScope || entry.scope === currentScope));
      return Boolean(item && nowMs < item.untilMs);
    },
    snapshot() {
      return { schema: MISSION_INERTIA_SCHEMA, history: history.map(item => ({ ...item })), recent: recent.map(item => ({ ...item })), frozen: [...frozen.values()].map(item => ({ ...item })) };
    }
  });
}
