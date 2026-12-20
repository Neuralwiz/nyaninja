# Adaptive discovery cycle

Status: one bounded cycle is implemented on the existing Mission journal. It is not a second supervisor, research runtime or memory store.

## What one cycle does

`mission_discovery_cycle` runs inside the current Mission when the turn is research or game-simulation work.

1. Perception records the caller's observation summary.
2. The caller supplies 2–4 hypotheses. The cycle does not invent them.
3. Runtime selection accepts only a registered domain: `balance_fixture` or `deterministic_world`. Any other domain fails closed.
4. Discovery seeds select a candidate. Sealed holdout seeds decide whether that candidate is retained.
5. Receipts are digest-checked before the result is journaled.
6. A prior lesson from another domain is marked `requires_reverification` and is not treated as evidence in the new domain.
7. The supervisor field says whether a declared weakness remains. It does not wake the Mission by itself.

## Limits

- The balance fixture measures deterministic upright time. It is not a physics engine or a robot controller.
- The world domain reuses `game_world_experiment` and its existing caveat.
- Results stay `simulation_evidence_only`. `causalLesson` stays `not_admitted`.
- The cycle does not edit project files, play a game in the browser or certify that a transferred lesson is true.
