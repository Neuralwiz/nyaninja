import { createWorld, stepWorld, runScenario, snapshotWorld, restoreWorld, worldDigest } from './deterministic-world.mjs';

// One concrete adapter exposes the minimum contracts needed by Experiment 001.
// This is intentionally not a general adapter framework yet.
export function createArenaAdapter() {
  return Object.freeze({
    id: 'nyaninja/discrete-oil-arena/v1',
    contract: Object.freeze({
      schema: 'nyaninja/adapter-contract/v1',
      adapterId: 'nyaninja/discrete-oil-arena',
      version: '1.0.0',
      operations: Object.freeze([
        Object.freeze({ id: 'world.create', method: 'createWorld' }),
        Object.freeze({ id: 'world.snapshot', method: 'snapshot' }),
        Object.freeze({ id: 'world.restore', method: 'restore' }),
        Object.freeze({ id: 'runtime.act', method: 'act' }),
        Object.freeze({ id: 'runtime.replay', method: 'runScenario' }),
        Object.freeze({ id: 'runtime.observe', method: 'observe' }),
        Object.freeze({ id: 'runtime.measure', method: 'measure' })
      ]),
      capabilities: Object.freeze([
        Object.freeze({ id: 'runtime.snapshot_restore', status: 'supported' }),
        Object.freeze({ id: 'runtime.deterministic_replay', status: 'supported' }),
        Object.freeze({ id: 'runtime.seeded_randomness', status: 'supported' }),
        Object.freeze({ id: 'runtime.external_io_recording', status: 'unsupported', reason: 'The toy world has no external I/O.' }),
        Object.freeze({ id: 'runtime.continuous_physics', status: 'unsupported', reason: 'The toy world is discrete and has no continuous physics engine.' })
      ]),
      limitations: Object.freeze([
        'This is a toy discrete world, not a production game runtime or general physics engine.',
        'The adapter has no browser, network or external I/O observation.',
        'Capability declarations are self-reported and require independent conformance evidence.'
      ])
    }),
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
