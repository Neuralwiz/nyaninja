import { createHash } from 'node:crypto';

export const BALANCE_FIXTURE_SCHEMA = 'nyaninja/balance-fixture/v1';
const fail = code => { throw new Error(code); };
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']' :
  value && typeof value === 'object' ? '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}' :
    JSON.stringify(value);
const hash = value => createHash('sha256').update(canonical(value)).digest('hex');

function finite(value, min, max, code) {
  if (!Number.isFinite(value) || value < min || value > max) fail(code);
  return value;
}

export function validateBalanceConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) fail('BALANCE_CONFIG_INVALID');
  if (Object.keys(config).some(key => !['comOffset', 'footSpan', 'jointGain'].includes(key))) fail('BALANCE_CONFIG_INVALID');
  return {
    comOffset: finite(config.comOffset, -1, 1, 'BALANCE_CONFIG_INVALID'),
    footSpan: finite(config.footSpan, 0.2, 1.5, 'BALANCE_CONFIG_INVALID'),
    jointGain: finite(config.jointGain, 0, 2, 'BALANCE_CONFIG_INVALID')
  };
}

/** Deterministic upright-time fixture. Not a physics engine or robot controller. */
export function runBalanceTrial({ config, seed, maxTicks = 40 } = {}) {
  const body = validateBalanceConfig(config);
  if (!Number.isSafeInteger(seed) || seed < 0) fail('BALANCE_SEED_INVALID');
  if (!Number.isSafeInteger(maxTicks) || maxTicks < 1 || maxTicks > 200) fail('BALANCE_TICKS_INVALID');
  let tilt = body.comOffset;
  let ticksUpright = 0;
  for (let tick = 0; tick < maxTicks; tick++) {
    const mixed = (Math.imul(seed + 1, 1103515245) + Math.imul(tick + 1, 12345)) >>> 0;
    const disturbance = ((mixed % 1000) / 1000) - 0.5;
    tilt += disturbance * (1 - body.jointGain * 0.25);
    const margin = body.footSpan - Math.abs(tilt);
    if (margin < 0) break;
    ticksUpright++;
    tilt *= 1 - Math.min(0.55, body.jointGain * 0.18);
  }
  const result = {
    schema: BALANCE_FIXTURE_SCHEMA,
    seed,
    maxTicks,
    config: body,
    ticksUpright,
    fell: ticksUpright < maxTicks
  };
  return Object.freeze({ ...result, evidenceDigest: hash(result) });
}

export function verifyBalanceTrial(result) {
  if (!result || result.schema !== BALANCE_FIXTURE_SCHEMA || !/^[a-f0-9]{64}$/.test(result.evidenceDigest ?? '')) return false;
  const { evidenceDigest, ...body } = result;
  return hash(body) === evidenceDigest;
}
