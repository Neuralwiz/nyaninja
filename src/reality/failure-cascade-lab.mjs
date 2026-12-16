import { createHash } from 'node:crypto';

export const FAILURE_CASCADE_SCHEMA = 'nyaninja/reality/failure-cascade-lab/v1';
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
  : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  : JSON.stringify(value);
const digest = value => createHash('sha256').update(canonical(value)).digest('hex');
const finite = value => typeof value === 'number' && Number.isFinite(value);
const bounded = (value, min, max) => finite(value) && value >= min && value <= max;
const fail = code => { throw new Error(code); };
const round = value => Number(value.toFixed(6));
const ID = /^[a-z][a-z0-9_-]{1,31}$/;

function normalizeConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      !Array.isArray(input.components) || input.components.length < 1 || input.components.length > 24 ||
      !Array.isArray(input.dependencies) || input.dependencies.length > 64 ||
      !input.spares || typeof input.spares !== 'object' || Array.isArray(input.spares) ||
      !bounded(input.crewHoursPerDay, 0, 1000)) fail('CASCADE_CONFIG_INVALID');
  const components = input.components.map(row => {
    if (!row || !ID.test(row.id ?? '') || !Number.isSafeInteger(row.criticality) ||
        row.criticality < 1 || row.criticality > 5 ||
        !bounded(row.repairHours, 0.1, 1000) ||
        !Number.isSafeInteger(row.diagnosisDays) || row.diagnosisDays < 0 || row.diagnosisDays > 30 ||
        !(row.sparePartId === null || row.sparePartId === undefined || ID.test(row.sparePartId))) fail('CASCADE_COMPONENT_INVALID');
    return { id: row.id, criticality: row.criticality, repairHours: row.repairHours,
      diagnosisDays: row.diagnosisDays, sparePartId: row.sparePartId ?? null };
  });
  const ids = new Set(components.map(row => row.id));
  if (ids.size !== components.length) fail('CASCADE_COMPONENT_DUPLICATE');
  const dependencies = input.dependencies.map(edge => {
    if (!edge || !ids.has(edge.from) || !ids.has(edge.to) || edge.from === edge.to) fail('CASCADE_DEPENDENCY_INVALID');
    return { from: edge.from, to: edge.to };
  });
  const edgeKeys = dependencies.map(edge => edge.from + '>' + edge.to);
  if (new Set(edgeKeys).size !== edgeKeys.length) fail('CASCADE_DEPENDENCY_DUPLICATE');
  const indegree = new Map([...ids].map(id => [id, 0]));
  const outgoing = new Map([...ids].map(id => [id, []]));
  for (const edge of dependencies) { outgoing.get(edge.from).push(edge.to); indegree.set(edge.to, indegree.get(edge.to) + 1); }
  const queue = [...ids].filter(id => indegree.get(id) === 0);
  let visited = 0;
  while (queue.length) {
    const id = queue.shift(); visited += 1;
    for (const target of outgoing.get(id)) {
      indegree.set(target, indegree.get(target) - 1);
      if (indegree.get(target) === 0) queue.push(target);
    }
  }
  if (visited !== ids.size) fail('CASCADE_DEPENDENCY_CYCLE');
  const spares = {};
  for (const [id, count] of Object.entries(input.spares)) {
    if (!ID.test(id) || !Number.isSafeInteger(count) || count < 0 || count > 10000) fail('CASCADE_SPARES_INVALID');
    spares[id] = count;
  }
  for (const row of components) if (row.sparePartId && !Object.hasOwn(spares, row.sparePartId)) spares[row.sparePartId] = 0;
  return { components, dependencies, crewHoursPerDay: input.crewHoursPerDay, spares };
}

function normalizeScenario(input, config, days) {
  const componentIds = new Set(config.components.map(row => row.id));
  if (!input || !ID.test(input.id ?? '') || !Array.isArray(input.faults) || input.faults.length > 32) fail('CASCADE_SCENARIO_INVALID');
  const seen = new Set();
  const faults = input.faults.map(fault => {
    if (!fault || !componentIds.has(fault.componentId) || !Number.isSafeInteger(fault.day) ||
        fault.day < 1 || fault.day > days || seen.has(fault.componentId)) fail('CASCADE_FAULT_INVALID');
    seen.add(fault.componentId);
    return { componentId: fault.componentId, day: fault.day };
  }).sort((a,b) => a.day - b.day || a.componentId.localeCompare(b.componentId));
  return { id: input.id, faults };
}

function simulate(config, scenario, days) {
  const components = new Map(config.components.map(row => [row.id, row]));
  const outgoing = new Map(config.components.map(row => [row.id, []]));
  for (const edge of config.dependencies) outgoing.get(edge.from).push(edge.to);
  const eventsByDay = new Map();
  for (const fault of scenario.faults) {
    if (!eventsByDay.has(fault.day)) eventsByDay.set(fault.day, []);
    eventsByDay.get(fault.day).push(fault);
  }
  const spares = { ...config.spares };
  const jobs = new Map();
  const trace = [];
  let outageDays = 0, criticalOutageDays = 0, componentOutageDays = 0, firstOutageDay = null;
  for (let day = 1; day <= days; day += 1) {
    for (const fault of eventsByDay.get(day) ?? []) {
      const component = components.get(fault.componentId);
      jobs.set(component.id, { componentId: component.id, faultDay: day,
        diagnosedDay: day + component.diagnosisDays, remainingHours: component.repairHours,
        repairStartedDay: null, repairedDay: null, spareConsumed: false });
    }
    let crewRemaining = config.crewHoursPerDay;
    const eligible = [...jobs.values()].filter(job => job.repairedDay === null && job.diagnosedDay <= day)
      .sort((a,b) => components.get(b.componentId).criticality - components.get(a.componentId).criticality ||
        a.faultDay - b.faultDay || a.componentId.localeCompare(b.componentId));
    for (const job of eligible) {
      const component = components.get(job.componentId);
      if (job.repairStartedDay === null) {
        if (component.sparePartId && spares[component.sparePartId] < 1) continue;
        if (component.sparePartId) { spares[component.sparePartId] -= 1; job.spareConsumed = true; }
        job.repairStartedDay = day;
      }
      if (crewRemaining <= 0) continue;
      const worked = Math.min(job.remainingHours, crewRemaining);
      job.remainingHours = round(job.remainingHours - worked);
      crewRemaining = round(crewRemaining - worked);
      if (job.remainingHours <= 0.000001) job.repairedDay = day;
    }
    const unavailable = new Set([...jobs.values()].filter(job => job.repairedDay === null).map(job => job.componentId));
    const queue = [...unavailable];
    while (queue.length) {
      for (const dependent of outgoing.get(queue.shift())) {
        if (!unavailable.has(dependent)) { unavailable.add(dependent); queue.push(dependent); }
      }
    }
    const unavailableRows = [...unavailable].sort().map(id => ({ id, criticality: components.get(id).criticality,
      directlyFaulted: jobs.has(id) && jobs.get(id).repairedDay === null }));
    const critical = unavailableRows.some(row => row.criticality >= 4);
    if (unavailable.size) { outageDays += 1; if (firstOutageDay === null) firstOutageDay = day; }
    if (critical) criticalOutageDays += 1;
    componentOutageDays += unavailable.size;
    trace.push({ day, injectedFaults: (eventsByDay.get(day) ?? []).map(row => row.componentId),
      unavailable: unavailableRows, crewHoursUsed: round(config.crewHoursPerDay - crewRemaining),
      crewHoursRemaining: crewRemaining, spareInventory: { ...spares },
      repairs: [...jobs.values()].sort((a,b) => a.componentId.localeCompare(b.componentId)).map(job => ({
        componentId: job.componentId, faultDay: job.faultDay, diagnosedDay: job.diagnosedDay,
        repairStartedDay: job.repairStartedDay, repairedDay: job.repairedDay,
        remainingHours: job.remainingHours, spareConsumed: job.spareConsumed,
        status: job.repairedDay !== null ? 'repaired' : day < job.diagnosedDay ? 'diagnosing' :
          job.repairStartedDay === null && components.get(job.componentId).sparePartId &&
          spares[components.get(job.componentId).sparePartId] < 1 ? 'awaiting_spare' :
          job.repairStartedDay === null ? 'queued_for_crew' : 'in_repair'
      })) });
  }
  const unresolved = [...jobs.values()].filter(job => job.repairedDay === null).map(job => job.componentId).sort();
  const summary = { scenarioId: scenario.id, days, firstOutageDay, outageDays, criticalOutageDays, componentOutageDays,
    faultsInjected: jobs.size, repairsCompleted: jobs.size - unresolved.length, unresolvedFaults: unresolved };
  const body = { schema: 'nyaninja/reality/failure-cascade-run/v1', configDigest: digest(config),
    scenarioDigest: digest(scenario), summary, traceDigest: digest(trace) };
  return { ...body, evidenceSha256: digest(body) };
}

export function runFailureCascadeExperiment({ config, scenarios, days = 90 } = {}) {
  if (!Number.isSafeInteger(days) || !bounded(days, 1, 365) ||
      !Array.isArray(scenarios) || scenarios.length < 1 || scenarios.length > 32) fail('CASCADE_EXPERIMENT_INPUT_INVALID');
  const normalizedConfig = normalizeConfig(config);
  const normalizedScenarios = scenarios.map(row => normalizeScenario(row, normalizedConfig, days));
  if (new Set(normalizedScenarios.map(row => row.id)).size !== normalizedScenarios.length) fail('CASCADE_SCENARIO_DUPLICATE');
  const runs = normalizedScenarios.map(scenario => simulate(normalizedConfig, scenario, days));
  const body = { schema: FAILURE_CASCADE_SCHEMA, model: 'dependency-dag-repair-scheduler/v1',
    admission: 'deterministic_scenario_simulation_only', days, inputs: { config: normalizedConfig, scenarios: normalizedScenarios },
    metrics: { scenarioCount: runs.length,
      scenariosWithCriticalOutage: runs.filter(run => run.summary.criticalOutageDays > 0).length,
      meanCriticalOutageDays: round(runs.reduce((sum,run) => sum + run.summary.criticalOutageDays,0) / runs.length),
      worstOutageDays: Math.max(...runs.map(run => run.summary.outageDays)),
      totalUnresolvedFaults: runs.reduce((sum,run) => sum + run.summary.unresolvedFaults.length,0) },
    runs, caveat: 'Deterministic software model of declared component dependencies, fault injections, diagnosis delays, spare inventory and crew-hour repair scheduling. Dependency edges and rates are user-supplied abstractions, not validated physical causality or empirical reliability data. Not a digital twin, safety case, life-support design or flight-operations tool.' };
  return { ...body, experimentSha256: digest(body) };
}

export function verifyFailureCascadeExperiment(result) {
  try {
    if (!result || result.schema !== FAILURE_CASCADE_SCHEMA ||
        result.admission !== 'deterministic_scenario_simulation_only') return false;
    const { experimentSha256, ...body } = result;
    if (!/^[a-f0-9]{64}$/.test(experimentSha256 ?? '') || digest(body) !== experimentSha256) return false;
    return canonical(runFailureCascadeExperiment({ ...result.inputs, days: result.days })) === canonical(result);
  } catch { return false; }
}
