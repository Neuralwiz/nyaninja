import { createHash } from 'node:crypto';

export const HABITAT_MODEL_SCHEMA = 'nyaninja/reality/mars-habitat/v2';
export const HABITAT_EXPERIMENT_SCHEMA = 'nyaninja/reality/mars-habitat-experiment/v2';
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
  : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  : JSON.stringify(value);
const digest = value => createHash('sha256').update(canonical(value)).digest('hex');
const finite = value => typeof value === 'number' && Number.isFinite(value);
const bounded = (value, min, max) => finite(value) && value >= min && value <= max;
const fail = code => { throw new Error(code); };
const round = value => Number(value.toFixed(6));

const LIMITS = Object.freeze({
  crew: [1, 12], days: [1, 365], capacity: [0.001, 1_000_000],
  rate: [0, 100_000], efficiency: [0, 1]
});

function validateHabitat(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('HABITAT_CONFIG_INVALID');
  const required = ['crew', 'power', 'water', 'oxygen', 'food', 'thermal'];
  if (required.some(key => !input[key] || typeof input[key] !== 'object')) fail('HABITAT_CONFIG_INVALID');
  const { crew } = input;
  if (!Number.isSafeInteger(crew) || !bounded(crew, ...LIMITS.crew)) fail('HABITAT_CREW_INVALID');
  const p = input.power, w = input.water, o = input.oxygen, f = input.food, t = input.thermal;
  for (const [value, key] of [[p.capacity,'power.capacity'],[p.initial,'power.initial'],[p.dailyGeneration,'power.dailyGeneration'],
    [w.capacity,'water.capacity'],[w.initial,'water.initial'],[w.dailyRecovery,'water.dailyRecovery'],
    [o.capacity,'oxygen.capacity'],[o.initial,'oxygen.initial'],[o.dailyGeneration,'oxygen.dailyGeneration'],
    [f.capacity,'food.capacity'],[f.initial,'food.initial'],[f.dailyProduction,'food.dailyProduction'],
    ]) {
    const max = key.endsWith('capacity') ? LIMITS.capacity[1] : LIMITS.rate[1];
    if (!bounded(value, key.endsWith('capacity') ? LIMITS.capacity[0] : 0, max)) fail('HABITAT_VALUE_INVALID:' + key);
  }
  for (const [value, key] of [[p.initial,'power'],[w.initial,'water'],[o.initial,'oxygen'],[f.initial,'food']]) {
    const cap = key === 'power' ? p.capacity : key === 'water' ? w.capacity : key === 'oxygen' ? o.capacity : f.capacity;
    if (value > cap) fail('HABITAT_INITIAL_EXCEEDS_CAPACITY:' + key);
  }
  for (const [value, key] of [[w.recoveryPower,'water.recoveryPower'],[o.generationPower,'oxygen.generationPower'],
    [f.productionPower,'food.productionPower'],[t.powerDemand,'thermal.powerDemand']]) {
    if (!bounded(value, 0, LIMITS.rate[1])) fail('HABITAT_VALUE_INVALID:' + key);
  }
  for (const [value, key] of [[w.recoveryEfficiency,'water.recoveryEfficiency'],[o.generationEfficiency,'oxygen.generationEfficiency'],
    [f.productionEfficiency,'food.productionEfficiency'],[t.powerEfficiency,'thermal.powerEfficiency']]) {
    if (!bounded(value, ...LIMITS.efficiency)) fail('HABITAT_EFFICIENCY_INVALID:' + key);
  }
  for (const [value, key] of [[w.dailyCrewUse,'water.dailyCrewUse'],[o.dailyCrewUse,'oxygen.dailyCrewUse'],
    [f.dailyCrewUse,'food.dailyCrewUse']]) if (!bounded(value, 0, LIMITS.rate[1])) fail('HABITAT_VALUE_INVALID:' + key);
  return structuredClone(input);
}

function validateScenario(scenario, days) {
  if (!scenario || typeof scenario !== 'object' || typeof scenario.id !== 'string' ||
      !/^[a-z][a-z0-9_-]{1,31}$/.test(scenario.id) || !Array.isArray(scenario.events) ||
      scenario.events.length > 32) fail('HABITAT_SCENARIO_INVALID');
  const seen = new Set();
  for (const event of scenario.events) {
    const key = event?.day + ':' + event?.type;
    if (!event || !Number.isSafeInteger(event.day) || event.day < 1 || event.day > days ||
        seen.has(key) || !['dust', 'water_leak', 'oxygen_fault', 'food_fault', 'thermal_fault'].includes(event.type) ||
        !bounded(event.severity, 0, 1)) fail('HABITAT_EVENT_INVALID');
    seen.add(key);
  }
  return {
    ...structuredClone(scenario),
    events: structuredClone(scenario.events).sort((a, b) => a.day - b.day || a.type.localeCompare(b.type))
  };
}

function simulate(configInput, scenarioInput, days) {
  const config = validateHabitat(configInput);
  if (!Number.isSafeInteger(days) || !bounded(days, ...LIMITS.days)) fail('HABITAT_DAYS_INVALID');
  const scenario = validateScenario(scenarioInput, days);
  const eventByDay = new Map();
  for (const event of scenario.events) {
    if (!eventByDay.has(event.day)) eventByDay.set(event.day, []);
    eventByDay.get(event.day).push(event);
  }
  const state = {
    day: 0, power: config.power.initial, water: config.water.initial,
    oxygen: config.oxygen.initial, food: config.food.initial
  };
  const trace = [];
  let firstCriticalDay = null;
  let criticalDays = 0;
  let energyShortfallDays = 0;
  for (let day = 1; day <= days; day += 1) {
    const dayEvents = eventByDay.get(day) ?? [];
    const severityFor = type => dayEvents.find(event => event.type === type)?.severity ?? 0;
    const dustDerate = severityFor('dust');
    const generation = config.power.dailyGeneration * (1 - dustDerate);
    const available = state.power + generation;
    const loads = [
      { id: 'thermal', demand: config.thermal.powerDemand, priority: 1 },
      { id: 'oxygen', demand: config.oxygen.generationPower, priority: 2 },
      { id: 'water', demand: config.water.recoveryPower, priority: 3 },
      { id: 'food', demand: config.food.productionPower, priority: 4 }
    ];
    let remaining = available;
    const powered = {};
    for (const load of loads) {
      powered[load.id] = load.demand === 0 ? 1 : Math.min(1, remaining / load.demand);
      remaining = Math.max(0, remaining - load.demand * powered[load.id]);
    }
    const used = available - remaining;
    const nextPower = Math.min(config.power.capacity, remaining);
    const thermalFraction = powered.thermal * config.thermal.powerEfficiency;
    const oxygenFault = severityFor('oxygen_fault');
    const waterLeak = severityFor('water_leak');
    const foodFault = severityFor('food_fault');
    const thermalFault = severityFor('thermal_fault');
    const waterRecovered = config.water.dailyRecovery * powered.water * config.water.recoveryEfficiency;
    const oxygenGenerated = config.oxygen.dailyGeneration * powered.oxygen * config.oxygen.generationEfficiency * (1 - oxygenFault);
    const foodProduced = config.food.dailyProduction * powered.food * config.food.productionEfficiency * (1 - foodFault);
    const waterDemand = config.water.dailyCrewUse * config.crew;
    const oxygenDemand = config.oxygen.dailyCrewUse * config.crew;
    const foodDemand = config.food.dailyCrewUse * config.crew;
    state.water = Math.min(config.water.capacity, Math.max(0, state.water + waterRecovered - waterDemand - waterDemand * waterLeak));
    state.oxygen = Math.min(config.oxygen.capacity, Math.max(0, state.oxygen + oxygenGenerated - oxygenDemand));
    state.food = Math.min(config.food.capacity, Math.max(0, state.food + foodProduced - foodDemand));
    state.power = nextPower;
    state.day = day;
    const reserves = {
      power: round(state.power / config.power.capacity),
      water: round(state.water / config.water.capacity),
      oxygen: round(state.oxygen / config.oxygen.capacity),
      food: round(state.food / config.food.capacity),
      thermal: round(thermalFraction * (1 - thermalFault))
    };
    const critical = reserves.water < 0.15 || reserves.oxygen < 0.15 || reserves.food < 0.15 ||
      reserves.power < 0.05 || reserves.thermal < 0.5;
    if (critical) {
      criticalDays += 1;
      if (firstCriticalDay === null) firstCriticalDay = day;
    }
    if (remaining < 0.000001 && used + 0.000001 < loads.reduce((sum, load) => sum + load.demand, 0)) energyShortfallDays += 1;
    trace.push({
      day, events: dayEvents.map(event => ({ type: event.type, severity: event.severity })),
      generatedPower: round(generation), usedPower: round(used), storedPower: round(state.power),
      recoveredWater: round(waterRecovered), generatedOxygen: round(oxygenGenerated),
      producedFood: round(foodProduced), reserves, critical
    });
  }
  const summary = {
    days, firstCriticalDay, criticalDays, energyShortfallDays,
    finalReserves: trace.at(-1)?.reserves ?? null,
    minimumReserves: Object.fromEntries(['power','water','oxygen','food','thermal'].map(key =>
      [key, round(Math.min(...trace.map(row => row.reserves[key])))])),
    scenarioId: scenario.id
  };
  const body = { schema: 'nyaninja/reality/mars-habitat-run/v2', model: HABITAT_MODEL_SCHEMA,
    configDigest: digest(config), scenarioDigest: digest(scenario), summary, traceDigest: digest(trace) };
  return { ...body, evidenceSha256: digest(body) };
}

export function runHabitatExperiment({ baseline, candidates, discoveryScenarios, holdoutScenarios, days = 90 } = {}) {
  const validSet = rows => Array.isArray(rows) && rows.length >= 2 && rows.length <= 16;
  if (!Array.isArray(candidates) || candidates.length < 1 || candidates.length > 4 ||
      !validSet(discoveryScenarios) || !validSet(holdoutScenarios)) fail('HABITAT_EXPERIMENT_INPUT_INVALID');
  const base = validateHabitat(baseline);
  const candidateIds = new Set();
  const normalized = candidates.map(row => {
    if (!row || !/^[a-z][a-z0-9_-]{1,31}$/.test(row.id ?? '') || row.id === 'baseline' || candidateIds.has(row.id)) fail('HABITAT_CANDIDATE_ID_INVALID');
    candidateIds.add(row.id);
    return { id: row.id, config: validateHabitat(row.config) };
  });
  const discovery = discoveryScenarios.map(row => validateScenario(row, days));
  const holdout = holdoutScenarios.map(row => validateScenario(row, days));
  if (new Set(discovery.map(row => row.id)).size !== discovery.length ||
      new Set(holdout.map(row => row.id)).size !== holdout.length ||
      discovery.some(row => holdout.some(other => row.id === other.id))) fail('HABITAT_SCENARIO_LEAKAGE');
  const runArm = (split, id, config, scenarios) => {
    const runs = scenarios.map(scenario => simulate(config, scenario, days));
    const metrics = {
      criticalScenarioRate: round(runs.filter(row => row.summary.criticalDays > 0).length / runs.length),
      meanCriticalDays: round(runs.reduce((sum, row) => sum + row.summary.criticalDays, 0) / runs.length),
      worstWaterReserve: round(Math.min(...runs.map(row => row.summary.minimumReserves.water))),
      worstOxygenReserve: round(Math.min(...runs.map(row => row.summary.minimumReserves.oxygen))),
      worstFoodReserve: round(Math.min(...runs.map(row => row.summary.minimumReserves.food))),
      worstPowerReserve: round(Math.min(...runs.map(row => row.summary.minimumReserves.power)))
    };
    const body = { split, id, configDigest: digest(config), runs, metrics };
    return { ...body, armSha256: digest(body) };
  };
  const discoveryArms = [{ id: 'baseline', config: base }, ...normalized]
    .map(row => runArm('discovery', row.id, row.config, discovery));
  const ranked = discoveryArms.filter(row => row.id !== 'baseline').sort((a,b) =>
    a.metrics.criticalScenarioRate - b.metrics.criticalScenarioRate ||
    a.metrics.meanCriticalDays - b.metrics.meanCriticalDays ||
    Math.min(b.metrics.worstWaterReserve,b.metrics.worstOxygenReserve,b.metrics.worstFoodReserve,b.metrics.worstPowerReserve) -
      Math.min(a.metrics.worstWaterReserve,a.metrics.worstOxygenReserve,a.metrics.worstFoodReserve,a.metrics.worstPowerReserve) ||
    a.id.localeCompare(b.id));
  const selected = ranked[0];
  const selectedConfig = normalized.find(row => row.id === selected.id).config;
  const holdoutArms = [
    runArm('holdout', 'baseline', base, holdout),
    runArm('holdout', selected.id, selectedConfig, holdout)
  ];
  const body = {
    schema: HABITAT_EXPERIMENT_SCHEMA, protocol: 'discovery-selection-sealed-holdout/v2',
    admission: 'simulation_evidence_only',
    model: HABITAT_MODEL_SCHEMA, days,
    scenarioSets: { discovery: digest(discovery), holdout: digest(holdout) },
    inputs: { baseline: base, candidates: normalized, discoveryScenarios: discovery, holdoutScenarios: holdout },
    selection: { method: 'lexicographic-criticality/v1', selectedCandidateId: selected.id,
      ranked: ranked.map((row,index) => ({ rank:index+1,id:row.id,metrics:row.metrics,armSha256:row.armSha256 })) },
    discovery: discoveryArms, holdout: holdoutArms,
    caveat: 'Conceptual deterministic resource-budget model only. It omits fluid dynamics, pressure, partial pressures, chemical processes, thermal dynamics, crew physiology, hardware behavior, radiation, gravity, detailed maintenance and many coupled effects. Not suitable for life-support design, safety decisions or flight operations.'
  };
  return { ...body, experimentSha256: digest(body) };
}

export function verifyHabitatExperiment(result) {
  try {
    if (!result || result.schema !== HABITAT_EXPERIMENT_SCHEMA ||
        result.protocol !== 'discovery-selection-sealed-holdout/v1' || result.admission !== 'simulation_evidence_only') return false;
    const { experimentSha256, ...body } = result;
    if (!/^[a-f0-9]{64}$/.test(experimentSha256 ?? '') || digest(body) !== experimentSha256) return false;
    if (!Array.isArray(result.discovery) || result.discovery.length < 2 || result.discovery.length > 5 ||
        !Array.isArray(result.holdout) || result.holdout.length !== 2) return false;
    for (const arm of [...result.discovery, ...result.holdout]) {
      const { armSha256, ...armBody } = arm;
      if (!/^[a-f0-9]{64}$/.test(armSha256 ?? '') || digest(armBody) !== armSha256 ||
          !Array.isArray(arm.runs) || arm.runs.length < 2 || arm.runs.some(run => {
            const { evidenceSha256, ...runBody } = run;
            return !/^[a-f0-9]{64}$/.test(evidenceSha256 ?? '') || digest(runBody) !== evidenceSha256;
          })) return false;
    }
    const selected = result.selection?.selectedCandidateId;
    if (result.discovery[0]?.split !== 'discovery' ||
        result.discovery.filter(row => row.id === 'baseline').length !== 1 ||
        result.holdout[0]?.id !== 'baseline' || result.holdout[1]?.id !== selected ||
        result.holdout.some(row => row.split !== 'holdout') ||
        result.selection.ranked?.[0]?.id !== selected ||
        !result.inputs?.baseline || !Array.isArray(result.inputs?.candidates) ||
        !Array.isArray(result.inputs?.discoveryScenarios) || !Array.isArray(result.inputs?.holdoutScenarios)) return false;
    const replay = runHabitatExperiment({ ...result.inputs, days: result.days });
    return canonical(replay) === canonical(result);
  } catch { return false; }
}
