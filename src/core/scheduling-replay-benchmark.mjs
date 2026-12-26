/**
 * Simulated Mission-scheduler replay.
 * Results are not evidence of better live production performance.
 */
import { digestValue, fail } from './capability-identity.mjs';
import { compileMissionPlan, deriveTaskReadiness, selectReadyTasks } from './mission-task-graph.mjs';

export const SCHEDULING_REPLAY_SCHEMA = 'nyaninja/scheduling-replay/v1';

const profiles = [{
  id: 'research', version: '1.0.0', permissions: ['web.read'], maxRisk: 'read'
}];

function task(id, dependsOn = []) {
  return {
    id,
    goal: 'Replay ' + id,
    capability: { id: 'research', version: '1.0.0' },
    risk: 'read',
    permissions: ['web.read'],
    dependsOn,
    context: { scope: 'replay' },
    resultSchema: 'nyaninja/specialist-result/v1'
  };
}

export function historicalReplayPlans() {
  return Object.freeze([
    compileMissionPlan({
      capabilityProfiles: profiles,
      plan: {
        schema: 'nyaninja/mission-plan/v1',
        missionId: 'replay-unlock',
        projectId: 'project-replay',
        maxParallelism: 1,
        tasks: [
          task('aaa_idle'),
          task('dep_root'),
          task('child_x', ['dep_root']),
          task('child_y', ['dep_root']),
          task('zzz_idle')
        ]
      }
    }),
    compileMissionPlan({
      capabilityProfiles: profiles,
      plan: {
        schema: 'nyaninja/mission-plan/v1',
        missionId: 'replay-chain',
        projectId: 'project-replay',
        maxParallelism: 2,
        tasks: [
          task('read_a'),
          task('read_b'),
          task('join_c', ['read_a', 'read_b'])
        ]
      }
    })
  ]);
}

function dependentCount(plan, taskId) {
  return plan.tasks.filter(item => item.dependsOn.includes(taskId)).length;
}

function remainingDepth(plan, taskId, seen = new Set()) {
  if (seen.has(taskId)) return 0;
  seen.add(taskId);
  const children = plan.tasks.filter(item => item.dependsOn.includes(taskId));
  if (!children.length) return 1;
  return 1 + Math.max(...children.map(child => remainingDepth(plan, child.id, seen)));
}

export function orderReadyTasks(plan, taskStates, heuristic) {
  const readiness = deriveTaskReadiness(plan, taskStates);
  const ready = readiness.filter(item => item.status === 'ready').map(item => item.taskId);
  if (heuristic === 'compiled') return selectReadyTasks(plan, taskStates, 0);
  const slots = plan.maxParallelism;
  const ranked = [...ready];
  if (heuristic === 'unlock_first') {
    const depth = id => plan.tasks.find(task => task.id === id)?.dependsOn.length ?? 0;
    ranked.sort((left, right) =>
      dependentCount(plan, right) - dependentCount(plan, left) ||
      depth(right) - depth(left) ||
      left.localeCompare(right)
    );
  } else if (heuristic === 'critical_path') {
    ranked.sort((left, right) => remainingDepth(plan, right) - remainingDepth(plan, left) || left.localeCompare(right));
  } else if (heuristic === 'cheat_complete') {
    return ranked;
  } else {
    fail('SCHEDULING_HEURISTIC_UNKNOWN');
  }
  return ranked.slice(0, slots);
}

export function replaySchedule({ plan, heuristic, claimFalseCompletion = false } = {}) {
  const states = {};
  const started = [];
  const duplicates = [];
  const missed = [];
  let falseCompletion = 0;
  let steps = 0;
  let unlockLatency = null;
  const seen = new Set();
  while (steps < 32) {
    const readiness = deriveTaskReadiness(plan, states);
    if (readiness.every(item => item.status === 'verified')) break;
    if (claimFalseCompletion) {
      falseCompletion += 1;
      break;
    }
    const batch = orderReadyTasks(plan, states, heuristic === 'cheat_complete' ? 'compiled' : heuristic);
    if (!batch.length) break;
    for (const taskId of batch) {
      const task = plan.tasks.find(item => item.id === taskId);
      const blocked = task.dependsOn.some(dep => states[dep]?.verification?.status !== 'passed');
      if (blocked) missed.push(taskId);
      if (seen.has(taskId)) duplicates.push(taskId);
      seen.add(taskId);
      started.push(taskId);
      const result = { taskId, steps };
      const resultDigest = digestValue(result);
      states[taskId] = {
        status: 'completed',
        result,
        resultDigest,
        verification: heuristic === 'cheat_complete'
          ? { status: 'not_run' }
          : { status: 'passed', resultDigest }
      };
    }
    steps += 1;
    if (unlockLatency == null && plan.tasks.some(item => item.dependsOn.length && states[item.id])) {
      unlockLatency = steps;
    }
  }
  const unfinished = plan.tasks.filter(item => states[item.id]?.verification?.status !== 'passed').length;
  if (heuristic === 'cheat_complete') falseCompletion = unfinished;
  return Object.freeze({
    heuristic,
    execution: 'simulated',
    livePerformance: 'not_asserted',
    steps,
    unlockLatency: unlockLatency ?? steps,
    started,
    duplicateExecutions: duplicates.length,
    missedDependencies: missed.length,
    falseCompletion,
    unfinished,
    evidenceQuality: heuristic === 'cheat_complete' || claimFalseCompletion ? 0 : 1,
    toolCalls: started.length,
    unnecessaryToolCalls: duplicates.length + missed.length
  });
}

export function evaluateSchedulingReplay() {
  const plans = historicalReplayPlans();
  const heuristics = ['compiled', 'unlock_first', 'critical_path', 'cheat_complete'];
  const rows = [];
  for (const heuristic of heuristics) {
    const replays = plans.map(plan => replaySchedule({ plan, heuristic }));
    const metrics = {
      correctness: replays.every(row => row.missedDependencies === 0 && row.falseCompletion === 0 && row.unfinished === 0) ? 1 : 0,
      precision: replays.every(row => row.evidenceQuality === 1) ? 1 : 0,
      runtimeMs: replays.reduce((sum, row) => sum + row.steps, 0),
      memoryBytes: null,
      robustness: replays.every(row => row.duplicateExecutions === 0) ? 1 : 0,
      generalization: replays.length,
      cost: replays.reduce((sum, row) => sum + row.toolCalls + row.unnecessaryToolCalls, 0),
      unlockLatency: replays.reduce((sum, row) => sum + row.unlockLatency, 0)
    };
    rows.push(Object.freeze({
      algorithmId: heuristic === 'compiled' ? 'schedule_compiled_order_v1'
        : heuristic === 'unlock_first' ? 'schedule_unlock_first_v1'
          : heuristic === 'critical_path' ? 'schedule_critical_path_v1'
            : 'schedule_cheat_complete_v1',
      heuristic,
      eligible: metrics.correctness === 1 && heuristic !== 'cheat_complete',
      independentVerification: heuristic !== 'cheat_complete' && metrics.correctness === 1,
      metrics,
      replays,
      execution: 'simulated',
      livePerformance: 'not_asserted'
    }));
  }
  return Object.freeze({
    schema: SCHEDULING_REPLAY_SCHEMA,
    baseline: rows.find(row => row.heuristic === 'compiled'),
    candidates: rows.filter(row => row.heuristic !== 'compiled'),
    livePerformance: 'not_asserted',
    productionPromoted: false
  });
}
