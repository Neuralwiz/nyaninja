const fail = code => { throw new Error(code); };
const MECHANICS = new Set(['movement','combat','collision','progression','score','restart']);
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
export function verifyGameplayContract({ before, after, restartAfter = null, snapshots = [], mechanics = ['movement','combat','collision','progression'], artifactDigest } = {}) {
  if (!Array.isArray(mechanics) || mechanics.length < 1 || mechanics.length > 6 ||
      mechanics.some(item => !MECHANICS.has(item)) || new Set(mechanics).size !== mechanics.length) {
    fail('GAMEPLAY_CONTRACT_MECHANICS_INVALID');
  }
  const digestValid = typeof artifactDigest === 'string' && /^[a-f0-9]{64}$/.test(artifactDigest);
  if (!digestValid) fail('GAMEPLAY_CONTRACT_ARTIFACT_DIGEST_INVALID');
  const validSnapshot = value => value && typeof value === 'object' && !Array.isArray(value);
  if (!validSnapshot(before) || !validSnapshot(after)) {
    return { schema:'nyaninja/gameplay-contract/v1', status:'not_run', verification:'not_run', artifactDigest, checks:mechanics.map(mechanic=>({mechanic,status:'not_run',reason:'GAMEPLAY_TELEMETRY_UNAVAILABLE'})), passed:0, failed:0, notRun:mechanics.length };
  }
  const observedStates = [after, ...(Array.isArray(snapshots) ? snapshots : [])]
    .filter(value => value && typeof value === 'object' && !Array.isArray(value));
  const checks = mechanics.map(mechanic => {
    let observed = false;
    let evidence = null;
    if (mechanic === 'movement') {
      const axes = ['player.x','player.y','player.z','player.position.x','player.position.y','player.position.z','player.worldX','player.worldY','player.worldZ','player.world.0','player.world.1','player.world.2'];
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
        'player.x','player.y','player.z','player.position.x','player.position.y','player.position.z','player.worldX','player.worldY','player.worldZ','player.world.0','player.world.1','player.world.2',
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
