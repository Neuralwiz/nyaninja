import { createHash } from 'node:crypto';
import { minimizeCounterexample } from './counterexample-minimizer.mjs';
import { createWorld, runScenario, snapshotWorld, restoreWorld, worldDigest } from './deterministic-world.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const EXPERIMENT = 'nyaninja/experiment-001/v1';
const exploitActions = Array.from({ length: 3 }, () => ({ type: 'ignite' }));

function replay(actions, config) {
  const initialState = createWorld(config);
  const snapshot = snapshotWorld(initialState);
  const first = runScenario({ initialState: restoreWorld(snapshot), actions });
  const second = runScenario({ initialState: restoreWorld(snapshot), actions });
  return { ...first, reproducible: first.traceDigest === second.traceDigest, initialDigest: snapshot.stateDigest };
}

export function runExperiment001({ seed = 17 } = {}) {
  const counterexample = minimizeCounterexample({
    actions: exploitActions,
    reproduces: actions => {
      const result = replay(actions, { seed, strategy: 'rush', ignitionRule: 'legacy' });
      return result.finalState.boss.health === 0 && result.finalState.events.filter(e => e.type === 'oil_ignited').length >= 3;
    }
  });
  const baselineActions = counterexample.status === 'minimized' ? counterexample.actions : exploitActions;
  const baseline = replay(baselineActions, { seed, strategy: 'rush', ignitionRule: 'legacy' });
  const exploitFound = baseline.finalState.boss.health === 0 && baseline.finalState.events.filter(e => e.type === 'oil_ignited').length >= 3;
  const candidates = [
    { id: 'candidate-edge-trigger', strategy: 'rush', ignitionRule: 'edge-triggered' },
    { id: 'candidate-sidestep', strategy: 'sidestep', ignitionRule: 'edge-triggered' },
    { id: 'candidate-guard', strategy: 'guard', ignitionRule: 'edge-triggered' }
  ].map(candidate => {
    const exploitReplay = replay(baselineActions, { seed, strategy: candidate.strategy, ignitionRule: candidate.ignitionRule });
    const holdout = replay([
      { type: 'wait' }, { type: 'wait' }, { type: 'strike' }, { type: 'strike' },
      { type: 'wait' }, { type: 'strike' }, { type: 'strike' }, { type: 'strike' },
      { type: 'strike' }, { type: 'strike' }, { type: 'strike' }, { type: 'strike' }
    ], { seed, strategy: candidate.strategy, ignitionRule: candidate.ignitionRule });
    const exploitBlocked = exploitReplay.finalState.boss.health > 0;
    const beatable = holdout.finalState.outcome === 'boss_defeated';
    const replayStable = exploitReplay.reproducible && holdout.reproducible;
    return {
      ...candidate,
      checks: {
        exploit_blocked: { status: exploitBlocked ? 'passed' : 'failed', bossHealth: exploitReplay.finalState.boss.health },
        holdout_beatable: { status: beatable ? 'passed' : 'failed', outcome: holdout.finalState.outcome },
        deterministic_replay: { status: replayStable ? 'passed' : 'failed' }
      },
      eligible: exploitBlocked && beatable && replayStable,
      evidence: { exploitTraceDigest: exploitReplay.traceDigest, holdoutTraceDigest: holdout.traceDigest }
    };
  });
  const eligible = candidates.filter(c => c.eligible);
  const promoted = eligible.sort((a, b) => (a.strategy === 'rush' ? 0 : 1) - (b.strategy === 'rush' ? 0 : 1) || a.id.localeCompare(b.id))[0] || null;
  const baselineDigest = worldDigest(baseline.finalState);
  return {
    schema: EXPERIMENT,
    experimentId: 'experiment-001-evolving-world',
    seed,
    model: { name: 'discrete-oil-arena', fidelity: 'toy_discrete_model', limitations: ['No continuous collision detection', 'No real physics engine', 'No external clock or network'] },
    baseline: {
      reproducible: baseline.reproducible,
      exploitFound,
      bossHealthAfterExploit: baseline.finalState.boss.health,
      repeatedIgnitions: baseline.finalState.events.filter(e => e.type === 'oil_ignited').length,
      traceDigest: baseline.traceDigest,
      stateDigest: baselineDigest
    },
    counterexample: {
      status: counterexample.status,
      minimality: counterexample.minimality,
      originalActionCount: exploitActions.length,
      minimizedActionCount: baselineActions.length,
      evaluations: counterexample.evaluations,
      actionDigest: digest(baselineActions),
      actions: baselineActions
    },
    candidates,
    promotion: promoted ? {
      status: 'candidate_selected',
      candidateId: promoted.id,
      revisionDigest: digest({ baselineDigest, candidate: promoted, evaluator: EXPERIMENT }),
      rollback: { available: true, priorRevisionDigest: baselineDigest, verification: 'not_run' }
    } : { status: 'not_promoted', reason: 'No candidate passed all frozen checks', rollback: { available: false, verification: 'not_run' } },
    overall: exploitFound && baseline.reproducible && promoted ? 'passed' : 'inconclusive'
  };
}
