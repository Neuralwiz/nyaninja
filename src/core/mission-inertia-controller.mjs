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
    safeId(item.key, 240) && safeId(item.tool) && safeId(item.failure, 64) &&
    Number.isSafeInteger(item.tsMs) && item.tsMs > 0 &&
    typeof item.weight === 'number' && Number.isFinite(item.weight) && item.weight > 0
  ).slice(-cfg.maxHistory);
  const frozen = new Map((compatible && Array.isArray(state.frozen) ? state.frozen : []).filter(item =>
    isRecord(item) && safeId(item.key, 240) && /^[a-f0-9]{64}$/.test(item.fingerprint ?? '') &&
    /^[a-f0-9]{64}$/.test(item.actionFingerprint ?? '') &&
    safeId(item.tool) && safeId(item.failure, 64) && Number.isSafeInteger(item.untilMs) && item.untilMs > 0
  ).slice(-cfg.maxFrozen).map(item => [item.key, { ...item }]));
  const actionKeyFor = (tool, actionFingerprint) => tool + ':' + actionFingerprint;
  const keyFor = (tool, actionFingerprint, failure) => actionKeyFor(tool, actionFingerprint) + ':' + failure;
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
      const key = keyFor(item.tool, actionFingerprint, failure);
      const fingerprint = /^[a-f0-9]{64}$/.test(item.fingerprint ?? '')
        ? item.fingerprint : sha256('nyaninja:mission-inertia-failure:v1:' + key);
      const priorFreeze = frozen.get(key);
      if (item.transition === 'RESOLVED') {
        // Progress-ledger RESOLVED events describe a tool/action pair, not the
        // earlier failure code. Clear the active freeze for that tool rather
        // than incorrectly looking up a synthetic NO_NEW_EVIDENCE key.
        const matchingFreeze = priorFreeze ?? [...frozen.values()].find(entry =>
          entry.tool === item.tool && entry.actionFingerprint === actionFingerprint);
        if (matchingFreeze) {
          frozen.delete(matchingFreeze.key);
          decisions.push({ tool: item.tool, failure: matchingFreeze.failure, fingerprint: matchingFreeze.fingerprint,
            actionFingerprint: matchingFreeze.actionFingerprint,
            strategyId: matchingFreeze.key, inertia: inertiaFor(matchingFreeze.key, nowMs),
            posture: 'resumed', directive: 'RESUME_STRATEGY', allowed: true, frozenUntilMs: null,
            reason: 'new_verified_progress_cleared_strategy_freeze' });
        }
        continue;
      }
      if (item.transition === 'PROGRESSED') continue;
      const weight = item.transition === 'REGRESSED' ? 1.5 : item.transition === 'SHIFTED' ? 0.5 : 1;
      history.push({ key, fingerprint, actionFingerprint, tool: item.tool, failure, tsMs: nowMs, weight, transition: item.transition });
      while (history.length > cfg.maxHistory) history.shift();
      const inertia = inertiaFor(key, nowMs);
      if (priorFreeze && nowMs < priorFreeze.untilMs) {
        decisions.push({ tool: item.tool, failure, fingerprint, actionFingerprint, strategyId: key, inertia,
          posture: 'freeze_and_isolate', directive: 'HOLD_AND_ESCALATE', allowed: false,
          frozenUntilMs: priorFreeze.untilMs, reason: 'strategy_remains_frozen_after_repeated_failure' });
      } else if (inertia >= cfg.freezeThreshold) {
        const untilMs = nowMs + cfg.freezeDurationMs;
        frozen.set(key, { key, fingerprint, actionFingerprint, tool: item.tool, failure, untilMs });
        while (frozen.size > cfg.maxFrozen) frozen.delete(frozen.keys().next().value);
        decisions.push({ tool: item.tool, failure, fingerprint, actionFingerprint, strategyId: key, inertia,
          posture: 'freeze_and_isolate', directive: 'HOLD_AND_ESCALATE', allowed: false,
          frozenUntilMs: untilMs, reason: 'inertia_reached_freeze_threshold' });
      } else if (inertia >= cfg.deepThreshold || item.transition === 'SHIFTED') {
        decisions.push({ tool: item.tool, failure, fingerprint, actionFingerprint, strategyId: key, inertia,
          posture: 'dig_deeper_same_root', directive: 'ALTERNATIVE_PROBE', allowed: true,
          frozenUntilMs: null, reason: 'inertia_requires_a_distinct_probe' });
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
    getActionFreeze(tool, actionFingerprint, nowMs = Date.now()) {
      if (!safeId(tool) || !/^[a-f0-9]{64}$/.test(actionFingerprint ?? '') || !Number.isSafeInteger(nowMs)) return null;
      const item = [...frozen.values()].find(entry =>
        entry.tool === tool && entry.actionFingerprint === actionFingerprint && nowMs < entry.untilMs);
      return item ? { ...item } : null;
    },
    isFrozen(tool, failure = 'NO_NEW_EVIDENCE', nowMs = Date.now(), actionFingerprint = null) {
      const action = /^[a-f0-9]{64}$/.test(actionFingerprint ?? '') ? actionFingerprint : fallbackActionFingerprint(tool);
      const item = frozen.get(keyFor(tool, action, failure));
      return Boolean(item && nowMs < item.untilMs);
    },
    snapshot() {
      return { schema: MISSION_INERTIA_SCHEMA, history: history.map(item => ({ ...item })), frozen: [...frozen.values()].map(item => ({ ...item })) };
    }
  });
}
