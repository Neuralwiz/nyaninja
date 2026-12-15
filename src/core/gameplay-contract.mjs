const fail = code => { throw new Error(code); };
const BUILT_IN_MECHANICS = new Set(['movement','combat','collision','progression','score','restart']);
const MECHANIC_ID = /^[a-z][a-z0-9._-]{1,63}$/;
const EVALUATOR_REASON = /^[A-Z0-9_.:-]{1,100}$/;

function boundedEvidence(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  try {
    const serialized = JSON.stringify(value);
    if (typeof serialized !== 'string' || serialized.length > 2048) return null;
    return JSON.parse(serialized);
  } catch { return null; }
}

function evaluateCustomMechanic(mechanic, evaluator, context) {
  if (typeof evaluator !== 'function') {
    return { mechanic, status:'not_run', reason:'GAMEPLAY_MECHANIC_VERIFIER_UNAVAILABLE' };
  }
  let result;
  try { result = evaluator(context); } catch {
    return { mechanic, status:'not_run', reason:'GAMEPLAY_MECHANIC_EVALUATOR_ERROR' };
  }
  if (!result || typeof result !== 'object' || typeof result.then === 'function') {
    return { mechanic, status:'not_run', reason:'GAMEPLAY_MECHANIC_EVALUATOR_INVALID' };
  }
  if (result.status === 'passed') {
    const evidence = boundedEvidence(result.evidence);
    return evidence
      ? { mechanic, status:'passed', evidence }
      : { mechanic, status:'not_run', reason:'GAMEPLAY_MECHANIC_EVALUATOR_INVALID' };
  }
  if (result.status === 'failed') {
    return { mechanic, status:'failed', reason:EVALUATOR_REASON.test(result.reason ?? '')
      ? result.reason : 'GAMEPLAY_MECHANIC_EVALUATOR_INVALID' };
  }
  if (result.status === 'not_run') {
    return { mechanic, status:'not_run', reason:EVALUATOR_REASON.test(result.reason ?? '')
      ? result.reason : 'GAMEPLAY_MECHANIC_EVALUATOR_NOT_RUN' };
  }
  return { mechanic, status:'not_run', reason:'GAMEPLAY_MECHANIC_EVALUATOR_INVALID' };
}
const numberAt = (value, path) => path.split('.').reduce((node, key) => node && typeof node === 'object' ? node[key] : undefined, value);
const counterDelta = (before, after, paths) => {
  let observed = false;
  for (const path of paths) {
    const a = numberAt(before, path), b = numberAt(after, path);
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    observed = true;
    if (b > a) return { observed:true, evidence:{ signal:path, before:a, after:b, delta:b-a } };
  }
  return { observed, evidence:null };
};

/**
 * Evaluates source-owned gameplay telemetry captured from the exact built artifact.
 * The game must expose window.__NYANINJA_GAMEPLAY__.snapshot() (or getState/state).
 * Browser input and screenshots alone are never interpreted as gameplay success.
 */
export function verifyGameplayContract({ before, after, restartAfter = null, snapshots = [], mechanics = ['movement','combat','collision','progression'], artifactDigest, mechanicEvaluators = null } = {}) {
  if (!Array.isArray(mechanics) || mechanics.length < 1 || mechanics.length > 24 ||
      mechanics.some(item => typeof item !== 'string' || !MECHANIC_ID.test(item)) ||
      new Set(mechanics).size !== mechanics.length) {
    fail('GAMEPLAY_CONTRACT_MECHANICS_INVALID');
  }
  if (mechanicEvaluators !== null && (!(mechanicEvaluators instanceof Map) || mechanicEvaluators.size > 24 ||
      [...mechanicEvaluators].some(([id, evaluator]) => typeof id !== 'string' || !MECHANIC_ID.test(id) || typeof evaluator !== 'function'))) {
    fail('GAMEPLAY_CONTRACT_EVALUATORS_INVALID');
  }
  const digestValid = typeof artifactDigest === 'string' && /^[a-f0-9]{64}$/.test(artifactDigest);
  if (!digestValid) fail('GAMEPLAY_CONTRACT_ARTIFACT_DIGEST_INVALID');
  const validSnapshot = value => value && typeof value === 'object' && !Array.isArray(value);
  if (!validSnapshot(before) || !validSnapshot(after)) {
    return { schema:'nyaninja/gameplay-contract/v1', status:'not_run', verification:'not_run', artifactDigest, checks:mechanics.map(mechanic=>({mechanic,status:'not_run',reason:'GAMEPLAY_TELEMETRY_UNAVAILABLE'})), passed:0, failed:0, notRun:mechanics.length };
  }
  const snapshotRows = Array.isArray(snapshots) ? snapshots : [];
  const observedStates = [after, ...snapshotRows]
    .filter(value => value && typeof value === 'object' && !Array.isArray(value));
  const evaluatorContext = Object.freeze({ before, after, restartAfter, snapshots:Object.freeze([...snapshotRows]), artifactDigest });
  const checks = mechanics.map(mechanic => {
    if (!BUILT_IN_MECHANICS.has(mechanic)) {
      return evaluateCustomMechanic(mechanic, mechanicEvaluators?.get(mechanic), evaluatorContext);
    }
    let observed = false;
    let evidence = null;
    if (mechanic === 'movement') {
      const axes = ['player.x','player.y','player.position.x','player.position.y','player.worldX','player.worldY'];
      for (const snapshot of observedStates) {
        for (const path of axes) {
          const a = numberAt(before,path), b = numberAt(snapshot,path);
          if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
          observed = true;
          if (Math.abs(b-a) > 0.001) {
            evidence = { signal:path, before:a, after:b, delta:b-a }; break;
          }
        }
        if (evidence) break;
      }
    } else if (mechanic === 'restart') {
      const counterPaths = ['game.restartCount','game.restarts','progression.restartCount','stats.restarts','restartCount','restarts'];
      const resetPaths = [
        'score.value','score.current','score.total','game.score','player.score',
        'player.x','player.y','player.position.x','player.position.y',
        'player.hp','player.health','player.lives','progression.wave','progression.level'
      ];
      const counter = counterDelta(before, after, counterPaths);
      observed ||= counter.observed;
      const resetSignals = resetPaths.map(path => {
        const restartState = restartAfter && typeof restartAfter === 'object' && !Array.isArray(restartAfter) ? restartAfter : after;
        const initial = numberAt(before, path), final = numberAt(restartState, path);
        if (initial === undefined || final === undefined || initial === null || final === null ||
            typeof initial !== typeof final || !['number','string','boolean'].includes(typeof initial)) return null;
        // Restart evidence must come from snapshots captured before the restart action.
        // The final state is deliberately excluded: a fresh game can advance again immediately
        // after restart and must not be mistaken for the pre-restart gameplay state.
        const changedDuringRun = (Array.isArray(snapshots) ? snapshots : []).some(snapshot => {
          const value = numberAt(snapshot, path);
          return value !== undefined && value !== null && typeof value === typeof initial && value !== initial;
        });
        return { path, initial, final, changedDuringRun, restored: final === initial };
      }).filter(Boolean);
      observed ||= resetSignals.length > 0;
      const restored = resetSignals.find(signal => signal.changedDuringRun && signal.restored);
      if (counter.evidence && restored) {
        evidence = { ...counter.evidence, resetSignal: restored.path, resetValue: restored.initial };
      } else if (counter.evidence && resetSignals.length === 0) {
        return { mechanic, status:'not_run', reason:'GAMEPLAY_RESTART_RESET_TELEMETRY_UNAVAILABLE' };
      } else if (counter.evidence) {
        return { mechanic, status:'failed', reason:'GAMEPLAY_RESTART_STATE_NOT_RESET' };
      } else if (!counter.observed) {
        return { mechanic, status:'not_run', reason:'GAMEPLAY_TELEMETRY_FIELD_UNAVAILABLE' };
      }
    } else {
      const paths = mechanic === 'combat' ? [
        'combat.attacks','combat.hits','combat.damageDealt','combat.kills',
        'player.attacks','player.damageDealt','stats.attacks','stats.damageDealt'
      ] : mechanic === 'collision' ? [
        'collisions.count','collisionCount','physics.collisionCount','stats.collisions'
      ] : mechanic === 'score' ? [
        'score.value','score.current','score.total','game.score','player.score',
        'progression.score','progression.foodEaten','stats.score'
      ] : mechanic === 'restart' ? [
        'game.restartCount','game.restarts','progression.restartCount',
        'stats.restarts','restartCount','restarts'
      ] : [
        'progression.xp','progression.level','progression.wave','progression.checkpoints',
        'progression.questsCompleted','progression.score','progression.foodEaten',
        'player.xp','player.level','stats.xp'
      ];
      for (const snapshot of observedStates) {
        const result = counterDelta(before,snapshot,paths);
        observed ||= result.observed;
        if (result.evidence) { evidence = result.evidence; break; }
      }
    }
    if (evidence) return { mechanic, status:'passed', evidence };
    if (!observed) return { mechanic, status:'not_run', reason:'GAMEPLAY_TELEMETRY_FIELD_UNAVAILABLE' };
    return { mechanic, status:'failed', reason:'GAMEPLAY_INVARIANT_NOT_OBSERVED' };
  });
  const passed = checks.filter(item=>item.status==='passed').length;
  const failed = checks.filter(item=>item.status==='failed').length;
  const status = failed ? 'failed' : passed === checks.length ? 'passed' : 'not_run';
  return { schema:'nyaninja/gameplay-contract/v1', status, verification:status, artifactDigest, checks, passed, failed, notRun:checks.length-passed-failed };
}
