import { createHash } from 'node:crypto';

const MODES = Object.freeze(['normal','watch','throttled','cooldown','probe','recovery']);
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const clamp = (value,min,max) => Math.max(min,Math.min(max,value));

/**
 * Deterministic, caller-clock-driven hysteretic backoff.
 * Recommendations only: this module never sleeps, cancels work, or authorizes execution.
 */
export function transitionReflexBackoff(previous = null, observation = {}, options = {}) {
  const now = Number.isFinite(observation.now) ? observation.now : 0;
  const prior = MODES.includes(previous?.mode) ? previous : { mode:'normal', enteredAt:now, pressure:0, cooldownMs:0, probeCount:0 };
  const pressure = clamp(Number.isFinite(observation.pressure) ? observation.pressure : 0, 0, 1);
  const healthy = observation.progress === true && pressure < 0.45;
  const thresholds = {
    watch: options.watchThreshold ?? 0.35,
    throttle: options.throttleThreshold ?? 0.58,
    cooldown: options.cooldownThreshold ?? 0.82
  };
  const dwell = Math.max(0, options.minimumDwellMs ?? 1500);
  const age = Math.max(0, now - (Number.isFinite(prior.enteredAt) ? prior.enteredAt : now));
  let mode = prior.mode, reason = 'hysteresis_hold', cooldownMs = prior.cooldownMs ?? 0;
  let probeCount = prior.probeCount ?? 0;
  if (mode === 'normal') {
    if (pressure >= thresholds.cooldown) { mode='cooldown'; reason='critical_pressure'; cooldownMs=Math.min(options.maxCooldownMs ?? 30000, Math.max(1000,(options.baseCooldownMs ?? 2000)*2)); }
    else if (pressure >= thresholds.throttle) { mode='throttled'; reason='high_pressure'; }
    else if (pressure >= thresholds.watch) { mode='watch'; reason='rising_pressure'; }
  } else if (mode === 'watch') {
    if (pressure >= thresholds.cooldown) { mode='cooldown'; reason='critical_pressure'; cooldownMs=options.baseCooldownMs ?? 2000; }
    else if (pressure >= thresholds.throttle) { mode='throttled'; reason='high_pressure'; }
    else if (healthy && age >= dwell) { mode='normal'; reason='pressure_relieved'; }
  } else if (mode === 'throttled') {
    if (pressure >= thresholds.cooldown) { mode='cooldown'; reason='critical_pressure'; cooldownMs=options.baseCooldownMs ?? 2000; }
    else if (healthy && pressure < thresholds.watch && age >= dwell) { mode='recovery'; reason='progress_resumed'; }
  } else if (mode === 'cooldown') {
    if (age >= cooldownMs) { mode='probe'; reason='cooldown_elapsed_probe_only'; probeCount=0; }
  } else if (mode === 'probe') {
    if (observation.probeOutcome === 'healthy' || (observation.progress === true && pressure < thresholds.watch)) { mode='recovery'; reason='probe_healthy'; }
    else if (observation.probeOutcome === 'unhealthy' || pressure >= thresholds.throttle) {
      mode='cooldown'; reason='probe_unhealthy'; cooldownMs=Math.min(options.maxCooldownMs ?? 30000,Math.max(options.baseCooldownMs ?? 2000,(prior.cooldownMs ?? 1000)*2)); probeCount++;
    }
  } else if (mode === 'recovery') {
    if (pressure >= thresholds.throttle) { mode='throttled'; reason='pressure_returned'; }
    else if (healthy && age >= dwell) { mode='normal'; reason='stable_recovery'; }
    else if (pressure >= thresholds.watch) { mode='watch'; reason='recovery_not_stable'; }
  }
  const next = { schema:'nyaninja/reflex-backoff/v1', mode, enteredAt:mode===prior.mode?prior.enteredAt:now,
    pressure, cooldownMs, probeCount, reason, actionTaken:false, executionAuthority:'none' };
  return Object.freeze({ ...next, digest:sha(next) });
}

export function formatReflexBackoff(state) {
  if (!state || state.schema !== 'nyaninja/reflex-backoff/v1' || !MODES.includes(state.mode)) throw new Error('REFLEX_STATE_INVALID');
  return 'SHADOW BACKOFF: '+state.mode.toUpperCase()+'; pressure '+Math.round(state.pressure*100)+'%; '+state.reason+'. Advisory only: do not cancel, sleep, execute or override trusted Policy.';
}
