import { createWorld, stepWorld, runScenario, snapshotWorld, restoreWorld, worldDigest } from './deterministic-world.mjs';

// One concrete adapter exposes the minimum contracts needed by Experiment 001.
// This is intentionally not a general adapter framework yet.
export function createArenaAdapter() {
  return Object.freeze({
    id: 'nyaninja/discrete-oil-arena/v1',
    capabilities: Object.freeze({
      snapshotRestore: true,
      deterministicReplay: true,
      seededRandomness: true,
      externalIORecording: false,
      continuousPhysics: false
    }),
    createWorld,
    snapshot: snapshotWorld,
    restore: restoreWorld,
    act: stepWorld,
    runScenario,
    observe(state) {
      return Object.freeze({
        tick: state.tick,
        playerHealth: state.player.health,
        bossHealth: state.boss.health,
        playerPosition: state.player.x,
        bossPosition: state.boss.x,
        fireTicksRemaining: state.arena.fire[4],
        outcome: state.outcome,
        eventCount: state.events.length,
        stateDigest: worldDigest(state)
      });
    },
    measure(result) {
      const state = result.finalState;
      return Object.freeze({
        bossDefeated: state.outcome === 'boss_defeated',
        playerSurvived: state.player.health > 0,
        remainingBossHealth: state.boss.health,
        ticksElapsed: state.tick,
        eventCount: state.events.length,
        traceDigest: result.traceDigest
      });
    }
  });
}
