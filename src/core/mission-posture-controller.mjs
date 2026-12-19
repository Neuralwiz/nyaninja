const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const LEVELS = Object.freeze({ normal: 0, alert: 1, cautious: 2, protective: 3 });
const DEFAULTS = Object.freeze({
  alertScore: 35, cautiousScore: 60, protectiveScore: 85,
  defaultTtlMs: 30_000, maxSignals: 64, maxScopes: 64
});
const safeScope = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/.test(value);
const safeId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/.test(value);

/**
 * A checkpoint-safe readiness field. Sensors publish bounded, scoped observations;
 * receptors read a posture and lower their own activity. This module never executes,
 * interrupts, authorizes or grants capabilities.
 */
export function createMissionPostureController(state = null, config = {}) {
  const cfg = { ...DEFAULTS, ...config };
  for (const key of ['alertScore', 'cautiousScore', 'protectiveScore']) {
    if (!Number.isFinite(cfg[key]) || cfg[key] < 1 || cfg[key] > 100) fail('MISSION_POSTURE_CONFIG_INVALID');
  }
  if (!(cfg.alertScore < cfg.cautiousScore && cfg.cautiousScore < cfg.protectiveScore) ||
      !Number.isSafeInteger(cfg.defaultTtlMs) || cfg.defaultTtlMs < 1 ||
      !Number.isSafeInteger(cfg.maxSignals) || cfg.maxSignals < 1 || cfg.maxSignals > 256 ||
      !Number.isSafeInteger(cfg.maxScopes) || cfg.maxScopes < 1 || cfg.maxScopes > 128) fail('MISSION_POSTURE_CONFIG_INVALID');

  const scopes = new Map();
  if (isRecord(state) && state.schema === 'nyaninja/mission-posture/v1' && Array.isArray(state.scopes)) {
    for (const row of state.scopes.slice(-cfg.maxScopes)) {
      if (!isRecord(row) || !safeScope(row.scope) || !Array.isArray(row.signals)) continue;
      const signals = row.signals.filter(item => isRecord(item) && safeId(item.id) &&
        Number.isFinite(item.score) && item.score >= 0 && item.score <= 100 &&
        Number.isSafeInteger(item.expiresAt) && item.expiresAt > 0 &&
        ['observed', 'inferred'].includes(item.evidence)).slice(-cfg.maxSignals);
      scopes.set(row.scope, new Map(signals.map(item => [item.id, { ...item }])));
    }
  }

  function levelFor(score) {
    return score >= cfg.protectiveScore ? 'protective'
      : score >= cfg.cautiousScore ? 'cautious'
      : score >= cfg.alertScore ? 'alert' : 'normal';
  }
  function evaluate(scope, nowMs) {
    const signals = scopes.get(scope) ?? new Map();
    for (const [id, signal] of signals) if (signal.expiresAt <= nowMs) signals.delete(id);
    if (!signals.size) scopes.delete(scope);
    const active = [...signals.values()];
    const score = active.reduce((max, item) => Math.max(max, item.score), 0);
    const level = levelFor(score);
    return Object.freeze({
      scope, level, score,
      activeSignalCount: active.length,
      signals: active.map(({ id, score: signalScore, evidence, expiresAt }) => ({ id, score: signalScore, evidence, expiresAt })),
      actionTaken: false,
      permissionsChanged: false
    });
  }

  return Object.freeze({
    observe({ scope, signals = [], replaceAttention = false, nowMs = Date.now() } = {}) {
      if (!safeScope(scope) || !Number.isSafeInteger(nowMs) || nowMs < 1 ||
          !Array.isArray(signals) || signals.length > cfg.maxSignals) fail('MISSION_POSTURE_INPUT_INVALID');
      let bucket = scopes.get(scope);
      if (!bucket) { bucket = new Map(); scopes.set(scope, bucket); }
      if (replaceAttention) {
        for (const id of bucket.keys()) if (id.startsWith('attention:')) bucket.delete(id);
      }
      for (const signal of signals) {
        if (!isRecord(signal) || !safeId(signal.id) ||
            !Number.isFinite(signal.score) || signal.score < 0 || signal.score > 100 ||
            !['observed', 'inferred'].includes(signal.evidence ?? 'observed')) fail('MISSION_POSTURE_SIGNAL_INVALID');
        const ttlMs = signal.ttlMs ?? cfg.defaultTtlMs;
        if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > 24 * 60 * 60_000) fail('MISSION_POSTURE_TTL_INVALID');
        // Inferred signals can raise monitoring posture but cannot independently
        // produce a protective posture.
        const score = signal.evidence === 'inferred' ? Math.min(signal.score, cfg.cautiousScore - 1) : signal.score;
        bucket.set(signal.id, { id: signal.id, score, evidence: signal.evidence ?? 'observed', expiresAt: nowMs + ttlMs });
      }
      while (scopes.size > cfg.maxScopes) scopes.delete(scopes.keys().next().value);
      return evaluate(scope, nowMs);
    },
    getPosture(scope, nowMs = Date.now()) {
      if (!safeScope(scope) || !Number.isSafeInteger(nowMs) || nowMs < 1) fail('MISSION_POSTURE_QUERY_INVALID');
      return evaluate(scope, nowMs);
    },
    getConcurrencyBudget({ scope, planMaxParallelism, resourceMaxParallelism = planMaxParallelism, nowMs = Date.now() } = {}) {
      if (!Number.isInteger(planMaxParallelism) || planMaxParallelism < 1 || planMaxParallelism > 4 ||
          !Number.isInteger(resourceMaxParallelism) || resourceMaxParallelism < 0 || resourceMaxParallelism > 4) {
        fail('MISSION_POSTURE_BUDGET_INVALID');
      }
      const posture = this.getPosture(scope, nowMs);
      const postureCap = posture.level === 'protective' ? 0
        : posture.level === 'cautious' ? 1
        : posture.level === 'alert' ? Math.min(2, planMaxParallelism) : planMaxParallelism;
      return Object.freeze({
        maxParallelism: Math.min(planMaxParallelism, resourceMaxParallelism, postureCap),
        source: 'resource-and-posture',
        posture: posture.level,
        postureScore: posture.score,
        scope
      });
    },
    snapshot() {
      return {
        schema: 'nyaninja/mission-posture/v1',
        scopes: [...scopes.entries()].map(([scope, bucket]) => ({
          scope, signals: [...bucket.values()].map(item => ({ ...item }))
        }))
      };
    }
  });
}
