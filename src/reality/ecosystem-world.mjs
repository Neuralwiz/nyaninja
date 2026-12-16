import { createHash } from 'node:crypto';

export const ECOSYSTEM_SCHEMA = 'nyaninja/reality-ecosystem/v1';
export const ECOSYSTEM_EXPERIMENT_SCHEMA = 'nyaninja/reality-ecosystem-experiment/v1';
const hash = value => createHash('sha256').update(canonical(value)).digest('hex');
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
const clone = value => structuredClone(value);
const fail = code => { throw new Error(code); };
const finite = value => typeof value === 'number' && Number.isFinite(value);
const bounded = (value, min, max) => finite(value) && value >= min && value <= max;

function normalizeWorld(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('ECOSYSTEM_WORLD_INVALID');
  const resourceCapacity = input.resourceCapacity;
  const regeneration = input.regeneration;
  if (!bounded(resourceCapacity, 1, 1_000_000) || !bounded(regeneration, 0, resourceCapacity * 0.5)) {
    fail('ECOSYSTEM_RESOURCE_CONFIG_INVALID');
  }
  if (!Array.isArray(input.species) || input.species.length < 1 || input.species.length > 6) fail('ECOSYSTEM_SPECIES_INVALID');
  const ids = new Set();
  const species = input.species.map(row => {
    if (!row || typeof row !== 'object' || !/^[a-z][a-z0-9_-]{1,31}$/.test(row.id ?? '') ||
        ids.has(row.id) || !bounded(row.population, 0, 100_000) ||
        !bounded(row.consumption, 0, 100) || !bounded(row.reproduction, 0, 0.25) ||
        !bounded(row.resilience, 0, 1)) fail('ECOSYSTEM_SPECIES_ENTRY_INVALID');
    ids.add(row.id);
    return { id: row.id, population: row.population, consumption: row.consumption,
      reproduction: row.reproduction, resilience: row.resilience };
  });
  return { schema: ECOSYSTEM_SCHEMA, resourceCapacity, regeneration, species };
}

function random01(state) {
  let x = state >>> 0;
  x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
  return (x >>> 0) / 0x100000000;
}

/** A deliberately bounded resource-competition model, not a general biological simulator. */
export function createEcosystem({ world, seed = 1, maxTicks = 100 } = {}) {
  const config = normalizeWorld(world);
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) fail('ECOSYSTEM_SEED_INVALID');
  if (!Number.isSafeInteger(maxTicks) || maxTicks < 1 || maxTicks > 500) fail('ECOSYSTEM_MAX_TICKS_INVALID');
  return {
    schema: ECOSYSTEM_SCHEMA, config, seed, maxTicks, tick: 0,
    rngState: (seed >>> 0) || 0x6d2b79f5,
    resources: config.resourceCapacity * 0.65,
    populations: Object.fromEntries(config.species.map(row => [row.id, row.population])),
    extinct: [], history: [], outcome: 'running'
  };
}

export function stepEcosystem(input, { pressure = 0 } = {}) {
  const state = clone(input);
  if (state.schema !== ECOSYSTEM_SCHEMA || state.outcome !== 'running') fail('ECOSYSTEM_NOT_RUNNING');
  if (!bounded(pressure, 0, 1)) fail('ECOSYSTEM_PRESSURE_INVALID');
  const climate = 0.85 + random01(state.rngState) * 0.3;
  state.rngState = (Math.imul(state.rngState ^ 0x9e3779b9, 1664525) + 1013904223) >>> 0;
  const effectiveRegen = state.config.regeneration * climate * (1 - pressure * 0.85);
  state.resources = Math.min(state.config.resourceCapacity, state.resources + effectiveRegen);
  const living = state.config.species.filter(row => state.populations[row.id] > 0);
  const totalDemand = living.reduce((sum, row) => sum + state.populations[row.id] * row.consumption, 0);
  const available = Math.min(state.resources, totalDemand);
  const allocation = totalDemand > 0 ? available / totalDemand : 1;
  let consumed = 0;
  for (const species of living) {
    const population = state.populations[species.id];
    const access = allocation * (1 - pressure * (1 - species.resilience) * 0.35);
    const growth = access >= 0.82
      ? 1 + species.reproduction * (0.35 + species.resilience * 0.65)
      : Math.max(0, 1 - (0.04 + (0.82 - access) * (0.7 - species.resilience * 0.35)));
    const next = Math.max(0, Math.min(1_000_000, population * growth));
    state.populations[species.id] = next < 0.01 ? 0 : Number(next.toFixed(6));
    consumed += population * species.consumption * access;
    if (state.populations[species.id] === 0 && !state.extinct.includes(species.id)) state.extinct.push(species.id);
  }
  state.resources = Math.max(0, state.resources - consumed);
  state.tick += 1;
  const totalPopulation = Object.values(state.populations).reduce((sum, value) => sum + value, 0);
  state.history.push({
    tick: state.tick, resources: Number(state.resources.toFixed(6)),
    totalPopulation: Number(totalPopulation.toFixed(6)),
    livingSpecies: living.filter(row => state.populations[row.id] > 0).length,
    pressure
  });
  if (totalPopulation <= 0) state.outcome = 'ecosystem_collapse';
  else if (state.tick >= state.maxTicks) state.outcome = 'completed';
  return state;
}

export function runEcosystem({ world, seed = 1, maxTicks = 100, pressureSchedule = [] } = {}) {
  if (!Array.isArray(pressureSchedule) || pressureSchedule.length > 500 ||
      pressureSchedule.some(row => !row || !Number.isSafeInteger(row.tick) || row.tick < 1 ||
        row.tick > maxTicks || !bounded(row.pressure, 0, 1))) fail('ECOSYSTEM_PRESSURE_SCHEDULE_INVALID');
  const schedule = new Map(pressureSchedule.map(row => [row.tick, row.pressure]));
  if (schedule.size !== pressureSchedule.length) fail('ECOSYSTEM_PRESSURE_TICK_DUPLICATE');
  let state = createEcosystem({ world, seed, maxTicks });
  const initialDigest = hash(state);
  while (state.outcome === 'running') state = stepEcosystem(state, { pressure: schedule.get(state.tick + 1) ?? 0 });
  const summary = {
    seed, outcome: state.outcome, ticks: state.tick,
    totalPopulation: Number(Object.values(state.populations).reduce((sum, value) => sum + value, 0).toFixed(6)),
    livingSpecies: Object.values(state.populations).filter(value => value > 0).length,
    extinctSpecies: [...state.extinct].sort(),
    remainingResources: Number(state.resources.toFixed(6)),
    minimumResources: state.history.reduce((min, row) => Math.min(min, row.resources), state.config.resourceCapacity)
  };
  const body = { schema: 'nyaninja/reality-ecosystem-run/v1', initialDigest, finalState: {
    tick: state.tick, populations: state.populations, resources: Number(state.resources.toFixed(6)),
    outcome: state.outcome
  }, summary, traceDigest: hash(state.history) };
  return { ...body, evidenceSha256: hash(body) };
}

function validateSeeds(discoverySeeds, holdoutSeeds) {
  const valid = rows => Array.isArray(rows) && rows.length >= 2 && rows.length <= 16 &&
    rows.every(seed => Number.isSafeInteger(seed) && seed >= 0 && seed <= 0xffffffff);
  if (!valid(discoverySeeds) || !valid(holdoutSeeds)) fail('ECOSYSTEM_SEEDS_INVALID');
  if (new Set(discoverySeeds).size !== discoverySeeds.length || new Set(holdoutSeeds).size !== holdoutSeeds.length ||
      discoverySeeds.some(seed => holdoutSeeds.includes(seed))) fail('ECOSYSTEM_SEED_LEAKAGE');
}

export function runEcosystemExperiment({ baseline, candidates, discoverySeeds, holdoutSeeds, maxTicks = 100, pressureSchedule = [] } = {}) {
  validateSeeds(discoverySeeds, holdoutSeeds);
  if (!Array.isArray(candidates) || candidates.length < 1 || candidates.length > 4) fail('ECOSYSTEM_CANDIDATES_INVALID');
  const base = normalizeWorld(baseline);
  const seen = new Set([hash(base)]);
  const candidateIds = new Set();
  const normalizedCandidates = candidates.map(row => {
    if (!row || !/^[a-z][a-z0-9_-]{1,31}$/.test(row.id ?? '') || row.id === 'baseline' || candidateIds.has(row.id)) fail('ECOSYSTEM_CANDIDATE_ID_INVALID');
    candidateIds.add(row.id);
    const world = normalizeWorld(row.world);
    const digest = hash(world);
    if (seen.has(digest)) fail('ECOSYSTEM_CANDIDATE_UNCHANGED');
    seen.add(digest);
    return { id: row.id, world, digest };
  });
  const runArm = (id, world, seeds) => {
    const runs = seeds.map(seed => runEcosystem({ world, seed, maxTicks, pressureSchedule }));
    const summaries = runs.map(row => row.summary);
    const body = { id, worldDigest: hash(world), runs: runs.map(row => ({ ...row })), aggregate: {
      meanFinalPopulation: Number((summaries.reduce((sum, row) => sum + row.totalPopulation, 0) / summaries.length).toFixed(6)),
      meanLivingSpecies: Number((summaries.reduce((sum, row) => sum + row.livingSpecies, 0) / summaries.length).toFixed(6)),
      collapseRate: Number((summaries.filter(row => row.outcome === 'ecosystem_collapse').length / summaries.length).toFixed(6)),
      meanRemainingResources: Number((summaries.reduce((sum, row) => sum + row.remainingResources, 0) / summaries.length).toFixed(6))
    }
    };
    return { ...body, armSha256: hash(body) };
  };
  const arms = [{ id: 'baseline', world: base }, ...normalizedCandidates.map(row => ({ id: row.id, world: row.world }))];
  const discovery = arms.map(row => runArm(row.id, row.world, discoverySeeds));
  const holdout = arms.map(row => runArm(row.id, row.world, holdoutSeeds));
  const body = {
    schema: ECOSYSTEM_EXPERIMENT_SCHEMA,
    protocol: 'matched-seed-discovery-holdout/v1',
    admission: 'simulation_evidence_only',
    causalLesson: 'not_admitted',
    bounds: { maxTicks, speciesPerWorld: 6, candidates: candidates.length, discoverySeeds: discoverySeeds.length, holdoutSeeds: holdoutSeeds.length },
    discovery, holdout,
    caveat: 'This bounded resource-competition model is not a biological simulator, general agent society, game engine, or proof of ecological stability. Holdout results are simulation evidence only.'
  };
  return { ...body, experimentSha256: hash(body) };
}

export function verifyEcosystemExperiment(result) {
  try {
    if (!result || result.schema !== ECOSYSTEM_EXPERIMENT_SCHEMA ||
        result.admission !== 'simulation_evidence_only' || result.causalLesson !== 'not_admitted' ||
        !/^[a-f0-9]{64}$/.test(result.experimentSha256 ?? '')) return false;
    const { experimentSha256, ...body } = result;
    if (hash(body) !== experimentSha256) return false;
    for (const arm of [...result.discovery, ...result.holdout]) {
      const { armSha256, ...armBody } = arm;
      if (!/^[a-f0-9]{64}$/.test(armSha256 ?? '') || hash(armBody) !== armSha256) return false;
      if (!Array.isArray(arm.runs) || arm.runs.length < 2 || arm.runs.length > 16) return false;
      for (const run of arm.runs) {
        if (!run || run.schema !== 'nyaninja/reality-ecosystem-run/v1' ||
            !/^[a-f0-9]{64}$/.test(run.evidenceSha256 ?? '') ||
            !/^[a-f0-9]{64}$/.test(run.traceDigest ?? '')) return false;
        const { evidenceSha256, ...runBody } = run;
        if (hash(runBody) !== evidenceSha256) return false;
      }
    }
    return true;
  } catch { return false; }
}
