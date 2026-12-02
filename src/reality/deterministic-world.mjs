import { createHash } from 'node:crypto';

export const WORLD_SCHEMA = 'nyaninja/reality-world/v1';
const STRATEGIES = new Set(['rush', 'sidestep', 'guard']);
const IGNITION_RULES = new Set(['legacy', 'edge-triggered', 'single-use']);
const hash = value => createHash('sha256').update(canonical(value)).digest('hex');
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  return JSON.stringify(value);
}
function clone(value) { return structuredClone(value); }
function nextRandom(state) {
  let x = state.rngState >>> 0;
  x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
  state.rngState = x >>> 0;
  return state.rngState / 0x100000000;
}

export function createWorld({ seed = 1, strategy = 'rush', ignitionRule = 'legacy', maxTicks = 20 } = {}) {
  if (!Number.isSafeInteger(seed) || seed < 0 || !STRATEGIES.has(strategy)) throw new Error('WORLD_CONFIG_INVALID');
  if (!IGNITION_RULES.has(ignitionRule)) throw new Error('IGNITION_RULE_INVALID');
  if (!Number.isSafeInteger(maxTicks) || maxTicks < 1 || maxTicks > 1000) throw new Error('WORLD_MAX_TICKS_INVALID');
  return {
    schema: WORLD_SCHEMA,
    config: { seed, strategy, ignitionRule, maxTicks },
    tick: 0,
    rngState: (seed >>> 0) || 0x6d2b79f5,
    player: { x: 1, health: 20 },
    boss: { x: 4, health: 12, shield: 0 },
    arena: { oil: [4], fire: { 4: 0 }, oilConsumed: false },
    events: [],
    outcome: 'running'
  };
}

// A deliberately small discrete arena model. It is not a general physics engine.
export function stepWorld(input, action = { type: 'wait' }) {
  const state = clone(input);
  if (state.schema !== WORLD_SCHEMA || state.outcome !== 'running') throw new Error('WORLD_NOT_RUNNING');
  if (!action || !['wait', 'ignite', 'strike'].includes(action.type)) throw new Error('ACTION_INVALID');
  const event = (type, data = {}) => state.events.push({ tick: state.tick + 1, type, ...data });
  const fireActive = state.arena.fire[4] > 0;

  if (action.type === 'ignite') {
    if (state.arena.oil.includes(state.boss.x)) {
      const mayIgnite = state.config.ignitionRule === 'legacy' ||
        (state.config.ignitionRule === 'edge-triggered' && !fireActive) ||
        (state.config.ignitionRule === 'single-use' && !state.arena.oilConsumed);
      if (mayIgnite) {
        state.boss.health = Math.max(0, state.boss.health - 3);
        event('oil_ignited', { bossDamage: 3, repeated: fireActive });
        if (state.config.ignitionRule === 'single-use') state.arena.oilConsumed = true;
        state.arena.fire[4] = 3;
      } else event('ignition_suppressed', {
        reason: state.config.ignitionRule === 'single-use' ? 'oil_consumed' : 'already_burning'
      });
    } else event('ignition_missed');
  } else if (action.type === 'strike' && Math.abs(state.player.x - state.boss.x) <= 1) {
    const damage = Math.max(1, 2 - state.boss.shield);
    state.boss.health = Math.max(0, state.boss.health - damage);
    event('player_strike', { damage });
  }

  if (state.boss.health > 0) {
    if (state.config.strategy === 'rush') {
      if (state.arena.fire[4] <= 0) state.boss.x += Math.sign(state.player.x - state.boss.x);
    } else if (state.config.strategy === 'sidestep') {
      state.boss.x += nextRandom(state) < 0.5 ? 1 : -1;
      state.boss.x = Math.max(0, Math.min(8, state.boss.x));
    } else {
      state.boss.shield = 1;
      if (fireActive) state.boss.x = 5;
      else if (Math.abs(state.player.x - state.boss.x) > 2) state.boss.x += Math.sign(state.player.x - state.boss.x);
    }
  }

  if (state.arena.fire[4] > 0 && state.boss.x === 4) {
    state.boss.health = Math.max(0, state.boss.health - 1);
    event('fire_tick_damage', { damage: 1 });
  }
  if (state.arena.fire[4] > 0) state.arena.fire[4] -= 1;
  state.tick += 1;
  if (state.boss.health <= 0) state.outcome = 'boss_defeated';
  else if (state.player.health <= 0) state.outcome = 'player_defeated';
  else if (state.tick >= state.config.maxTicks) state.outcome = 'timeout';
  return state;
}

export function runScenario({ initialState, actions }) {
  if (!Array.isArray(actions) || actions.length > 200) throw new Error('SCENARIO_ACTIONS_INVALID');
  let state = clone(initialState);
  const trace = [{ tick: 0, stateDigest: hash(state) }];
  for (const action of actions) {
    if (state.outcome !== 'running') break;
    state = stepWorld(state, action);
    trace.push({ tick: state.tick, stateDigest: hash(state) });
  }
  return { finalState: state, trace, traceDigest: hash(trace), stateDigest: hash(state) };
}

export function snapshotWorld(state) {
  return Object.freeze({ schema: 'nyaninja/world-snapshot/v1', state: clone(state), stateDigest: hash(state) });
}
export function restoreWorld(snapshot) {
  if (snapshot?.schema !== 'nyaninja/world-snapshot/v1' || hash(snapshot.state) !== snapshot.stateDigest) throw new Error('SNAPSHOT_INTEGRITY_FAILED');
  return clone(snapshot.state);
}
export function worldDigest(value) { return hash(value); }
