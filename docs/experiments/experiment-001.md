# Experiment 001 — The Evolving World

Status: **implemented local deterministic prototype; not a production physics simulation**.

## Purpose

Prove the smallest end-to-end reality experiment before building a general experiment platform. The prototype creates a seeded arena, snapshots and restores it, replays scenarios, reproduces a deliberately seeded repeated-ignition exploit, minimizes the exploit sequence with bounded delta debugging, evaluates three candidate boss configurations against frozen checks, and emits digest-bound run evidence.

## Run

```sh
npm run experiment:001
npm run experiment:001 -- --seed=42
```

## What the prototype actually models

- A discrete one-dimensional arena with a player, boss, oil tile and timed fire.
- Integer health, movement, a small action vocabulary and a seeded PRNG.
- A legacy ignition rule that applies damage on every ignition request while the boss remains on the oil tile.
- An edge-triggered candidate rule that applies ignition damage only when fire transitions from inactive to active.
- Snapshot integrity, deterministic replay, event traces and SHA-256 digests.

It does **not** model continuous collision detection, real rigid-body physics, animation, networking, external clocks, real-time scheduling or a production game engine. Its determinism claim is limited to this pure Node.js model and the captured inputs/configuration.

## Frozen evaluation

Each candidate is evaluated with the same seed and two scenarios:

1. Repeated ignition exploit replay: candidate must keep the boss alive.
2. Holdout combat sequence: candidate must remain beatable by the fixed player action sequence.
3. Replay repeatability: identical inputs must produce identical trace digests.
4. Counterexample minimization: the reducer removes irrelevant actions and reports `one_minimal` only when no single remaining action can be removed while preserving the exploit. If its evaluation budget is exhausted or the predicate errors, minimality remains `not_established`.

Candidates that fail any hard check are ineligible. The current tie-break prefers the least behavioral change, then stable candidate ID. This is a deterministic prototype evaluator, not an adaptive intelligence or a statistically validated balance model.

## Promotion and rollback boundary

The runner can select a candidate and emits a revision digest plus the prior baseline digest as a rollback reference. It does **not** write a durable revision, deploy a build, or execute a rollback. Accordingly, rollback verification is explicitly `not_run`, and `candidate_selected` must not be described as a production promotion.

## Next acceptance gates

- Persist immutable experiment manifests and receipts in a durable store.
- Bind evaluator code/version, scenario digest, seed, environment fingerprint and candidate artifact digest into one manifest.
- Add adversarial action generation and independent holdout ownership.
- Add independent holdout ownership so candidate code cannot inspect or alter evaluation fixtures.
- Replace the toy arena with a real game-runtime adapter only after this contract is stable.
- Implement verified revision promotion and an executed rollback test before claiming the full vertical slice is complete.
