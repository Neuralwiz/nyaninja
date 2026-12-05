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
export function verifyGameplayContract({ before, after, snapshots = [], mechanics = ['movement','combat','collision','progression'], artifactDigest } = {}) {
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
