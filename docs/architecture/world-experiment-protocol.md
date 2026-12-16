# Deterministic World Experiment Protocol

The World Experiment Protocol is a bounded bridge between the existing deterministic
Reality world fixture and evidence-led game iteration.

## What it does

- Runs a baseline and candidate configurations against identical scenario actions.
- Uses disjoint discovery and holdout seeds to prevent accidental seed reuse.
- Replays every arm from the same integrity-checked initial snapshot.
- Records trace/state digests, outcomes, metrics and per-arm evidence digests.
- Produces a digest over the complete experiment and its candidate summaries.
- Rejects malformed plans, duplicate identities, invalid actions and oversized runs.

## What it does not claim

This protocol currently exercises the deliberately small discrete arena in
`src/reality/deterministic-world.mjs`. It is not a general-purpose physics engine,
ecosystem simulator, 3D runtime or browser playtest.

A reproducible simulation observation is not proof of fun, balance, real-player
behavior, general stability or a causal effect. Results are marked
`simulation_evidence_only`; they do not create or admit a causal lesson. The
existing causal-learning admission path still requires matched conditions,
independent verification and unseen holdouts.

## API

`runWorldExperiment(input)` accepts:

- `experimentId`: stable lowercase identifier.
- `metric`: `boss_health_remaining`, `player_health_remaining` or `ticks_survived`.
- `maxTicks`: 1–1000.
- `baseline`: deterministic-world strategy and ignition rule.
- `candidates`: 1–8 uniquely identified alternative configurations.
- `scenarios`: 1–12 action sequences, each 1–200 actions.
- `discoverySeeds`: 3–24 unique seeds.
- `holdoutSeeds`: 2–24 unique seeds, disjoint from discovery.

`verifyWorldExperiment(result)` verifies the envelope digest and every arm evidence
digest before downstream consumers use the result.

## Next integration boundary

The next step is to let the project Mission build candidate configurations from an
owner-authored game contract, execute this protocol through the existing Reality
tool registry, and attach its digest to the Mission journal and game-quality
observations. Asset changes must separately invalidate build/render evidence through
the existing asset manifest and Browser Run audit; simulation-only evidence must
never satisfy visual or gameplay objectives.
