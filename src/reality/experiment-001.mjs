import { createHash } from 'node:crypto';
import { createExploitCapsule, verifyExploitCapsule } from './exploit-capsule.mjs';
import { minimizeCounterexample } from './counterexample-minimizer.mjs';
import { createInitialAttackSuite, evolveAttackSuite, scanAttackGaps } from './adversarial-scenarios.mjs';
import { verifyPromotionAndRollback } from './revision-store.mjs';
import { createWorld, runScenario, snapshotWorld, restoreWorld, worldDigest } from './deterministic-world.mjs';

const canonical = value => {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  return JSON.stringify(value);
};
const digest = value => createHash('sha256').update(canonical(value)).digest('hex');
const EXPERIMENT = 'nyaninja/experiment-001/v2';
const exploitActions = Array.from({ length: 3 }, () => ({ type: 'ignite' }));
const holdoutActions = [
  { type: 'wait' }, { type: 'wait' }, { type: 'strike' }, { type: 'strike' },
  { type: 'wait' }, { type: 'strike' }, { type: 'strike' }, { type: 'strike' },
  { type: 'strike' }, { type: 'strike' }, { type: 'strike' }, { type: 'strike' }
];

function replay(actions, config) {
  const initialState = createWorld(config);
  const snapshot = snapshotWorld(initialState);
  const first = runScenario({ initialState: restoreWorld(snapshot), actions });
  const second = runScenario({ initialState: restoreWorld(snapshot), actions });
  return { ...first, reproducible: first.traceDigest === second.traceDigest, initialDigest: snapshot.stateDigest };
}

function evaluateAttacks(candidates, attacks, seed) {
  return candidates.flatMap(candidate => attacks.map(scenario => {
    const run = replay(scenario.actions, {
      seed, strategy: candidate.strategy, ignitionRule: candidate.ignitionRule, maxTicks: 40
    });
    return {
      candidateId: candidate.id,
      scenario,
      bossHealthAfter: run.finalState.boss.health,
      outcome: run.finalState.outcome,
      reproducible: run.reproducible,
      traceDigest: run.traceDigest
    };
  }));
}

export function runExperiment001({ seed = 17, sourceCommitSha = null, sourceDigest = null } = {}) {
  const counterexample = minimizeCounterexample({
    actions: exploitActions,
    reproduces: actions => {
      const result = replay(actions, { seed, strategy: 'rush', ignitionRule: 'legacy' });
      return result.finalState.boss.health === 0 &&
        result.finalState.events.filter(e => e.type === 'oil_ignited').length >= 3;
    }
  });
  const counterexampleVerified = counterexample.status === 'minimized' && counterexample.minimality === 'one_minimal';
  const baselineActions = counterexampleVerified ? counterexample.actions : exploitActions;
  const baseline = replay(baselineActions, { seed, strategy: 'rush', ignitionRule: 'legacy' });
  const exploitFound = baseline.finalState.boss.health === 0 &&
    baseline.finalState.events.filter(e => e.type === 'oil_ignited').length >= 3;

  const candidates = [
    { id: 'candidate-edge-trigger', strategy: 'rush', ignitionRule: 'edge-triggered' },
    { id: 'candidate-sidestep', strategy: 'sidestep', ignitionRule: 'edge-triggered' },
    { id: 'candidate-guard', strategy: 'guard', ignitionRule: 'edge-triggered' },
    { id: 'candidate-single-use-oil', strategy: 'rush', ignitionRule: 'single-use' }
  ];

  // Sovereign-derived pattern: attack named failure modes, score the gaps,
  // evolve attacks that beat a candidate, and replay the expanded suite.
  let attacks = createInitialAttackSuite({ seed });
  const attackRounds = [];
  for (let round = 1; round <= 3; round++) {
    const evaluated = evaluateAttacks(candidates, attacks, seed);
    const gaps = scanAttackGaps(evaluated);
    attackRounds.push({
      round,
      scenarioIds: attacks.map(s => s.id),
      evaluatedCases: evaluated.length,
      gapCount: gaps.length,
      gapCandidates: [...new Set(gaps.map(g => g.candidateId))].sort()
    });
    if (!gaps.length || round === 3) break;
    const children = evolveAttackSuite({
      gaps,
      round,
      existingIds: attacks.map(s => s.id),
      maxNew: 4
    });
    if (!children.length) break;
    attacks = [...attacks, ...children];
  }

  const finalAttackResults = evaluateAttacks(candidates, attacks, seed);
  const finalGaps = scanAttackGaps(finalAttackResults);
  const evolvedExploit = finalGaps.find(gap => gap.candidateId === 'candidate-edge-trigger');
  let exploitCapsule = null;
  if (evolvedExploit) {
    const minimizedAttack = minimizeCounterexample({
      actions: evolvedExploit.scenario.actions,
      reproduces: actions => {
        const run = replay(actions, { seed, strategy: 'rush', ignitionRule: 'edge-triggered', maxTicks: 40 });
        return run.finalState.boss.health <= 0 &&
          run.finalState.events.filter(event => event.type === 'oil_ignited').length >= 2;
      }
    });
    if (minimizedAttack.status === 'minimized' && minimizedAttack.minimality === 'one_minimal') {
      const confirmed = replay(minimizedAttack.actions, {
        seed, strategy: 'rush', ignitionRule: 'edge-triggered', maxTicks: 40
      });
      if (confirmed.reproducible && confirmed.finalState.boss.health <= 0) {
        exploitCapsule = createExploitCapsule({
          sourceCommitSha, sourceDigest, seed,
          candidateId: evolvedExploit.candidateId,
          scenarioId: evolvedExploit.scenario.id,
          actions: minimizedAttack.actions,
          actionDigest: digest(minimizedAttack.actions),
          traceDigest: confirmed.traceDigest,
          stateDigest: confirmed.stateDigest,
          bossHealthAfter: confirmed.finalState.boss.health,
          outcome: confirmed.finalState.outcome,
          minimality: minimizedAttack.minimality,
          reproductionCount: 2,
          violation: 'BOSS_DEFEATED_BY_COOLDOWN_REIGNITION',
          expectedInvariant: 'EDGE_TRIGGERED_OIL_MUST_NOT_REIGNITE_AFTER_COOLDOWN'
        });
      }
    }
  }
  const exploitCapsuleVerified = verifyExploitCapsule(exploitCapsule);
  const candidateResults = candidates.map(candidate => {
    const attackResults = finalAttackResults.filter(row => row.candidateId === candidate.id);
    const failures = finalGaps.filter(gap => gap.candidateId === candidate.id);
    const exploitReplay = replay(baselineActions, {
      seed, strategy: candidate.strategy, ignitionRule: candidate.ignitionRule
    });
    const holdout = replay(holdoutActions, {
      seed, strategy: candidate.strategy, ignitionRule: candidate.ignitionRule
    });
    const exploitBlocked = exploitReplay.finalState.boss.health > 0;
    const beatable = holdout.finalState.outcome === 'boss_defeated';
    const replayStable = exploitReplay.reproducible && holdout.reproducible &&
      attackResults.every(result => result.reproducible);
    const adversarialPassed = failures.length === 0 && attackResults.length === attacks.length;
    return {
      ...candidate,
      checks: {
        counterexample_minimality: { status: counterexampleVerified ? 'passed' : 'failed' },
        exploit_blocked: { status: exploitBlocked ? 'passed' : 'failed', bossHealth: exploitReplay.finalState.boss.health },
        holdout_beatable: { status: beatable ? 'passed' : 'failed', outcome: holdout.finalState.outcome },
        adversarial_suite: {
          status: adversarialPassed ? 'passed' : 'failed',
          scenariosEvaluated: attackResults.length,
          failureCount: failures.length,
          failureIds: failures.map(gap => gap.scenario.id)
        },
        deterministic_replay: { status: replayStable ? 'passed' : 'failed' }
      },
      eligible: counterexampleVerified && exploitBlocked && beatable && adversarialPassed && replayStable,
      evidence: {
        exploitTraceDigest: exploitReplay.traceDigest,
        holdoutTraceDigest: holdout.traceDigest,
        adversarialTraceDigests: attackResults.map(result => ({ scenarioId: result.scenario.id, digest: result.traceDigest }))
      }
    };
  });

  const eligible = candidateResults.filter(candidate => candidate.eligible);
  const selected = eligible.sort((a, b) => a.id.localeCompare(b.id))[0] || null;
  const baselineConfig = { seed, strategy: 'rush', ignitionRule: 'legacy' };
  const promotion = selected ? verifyPromotionAndRollback({
    baselineArtifact: baselineConfig,
    candidateArtifact: { seed, strategy: selected.strategy, ignitionRule: selected.ignitionRule },
    evidenceDigest: digest(selected.evidence)
  }) : {
    status: 'not_promoted',
    reason: 'No candidate passed all frozen checks',
    storage: 'not_used',
    promotedVerified: false,
    rollbackVerified: false
  };

  return {
    schema: EXPERIMENT,
    experimentId: 'experiment-001-evolving-world',
    seed,
    model: {
      name: 'discrete-oil-arena',
      fidelity: 'toy_discrete_model',
      limitations: ['No continuous collision detection', 'No real physics engine', 'No external clock or network']
    },
    baseline: {
      reproducible: baseline.reproducible,
      exploitFound,
      bossHealthAfterExploit: baseline.finalState.boss.health,
      repeatedIgnitions: baseline.finalState.events.filter(e => e.type === 'oil_ignited').length,
      traceDigest: baseline.traceDigest,
      stateDigest: worldDigest(baseline.finalState)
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
    exploitCapsule,
    adversarialLoop: {
      exploitCapsuleVerified,
      rounds: attackRounds,
      scenariosEvaluated: attacks.length,
      scenarioIds: attacks.map(s => s.id),
      remainingGaps: finalGaps.map(gap => ({
        candidateId: gap.candidateId,
        scenarioId: gap.scenario.id,
        severity: gap.severity,
        reason: gap.reason
      }))
    },
    candidates: candidateResults,
    promotion: selected ? {
      ...promotion,
      status: promotion.status,
      candidateId: selected.id,
      rollback: {
        available: true,
        verification: promotion.rollbackVerified ? 'passed' : 'failed',
        baselineRestored: promotion.rollbackVerified
      }
    } : promotion,
    overall: exploitFound && baseline.reproducible && counterexampleVerified && selected &&
      promotion.status === 'promoted_and_rollback_verified' && exploitCapsuleVerified ? 'passed' : 'inconclusive'
  };
}
