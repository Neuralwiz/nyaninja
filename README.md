# NyaNinja

The next-generation foundation for an autonomous creation and engineering system. Built around one Operator, policy-governed capabilities, durable project context, and source-bound evidence.

This repository is intentionally starting with executable trust and execution foundations—not placeholder agent modules. See `ARCHITECTURE.md` and `SECURITY.md` for the initial design.

## Agent-loop foundation (implemented)

- Provider-neutral `runAgent`: think → typed tool call → execution → receipt → continue.
- Explicit tool registry; tools are exposed to the model only when registered for the run.
- Mandatory authorization and answer-truth adapters; external-risk tools are held for owner approval, never executed by this loop.
- Per-run step/call/time/input limits, deterministic idempotency keys, and timeout outcomes recorded as `unknown` to prevent blind replay.
- Append-only, sequence-numbered SHA-256 run journal with hydration and chain verification. The current store is in-memory/test-oriented; a durable Cloudflare storage adapter is not yet wired.

This is an executable orchestration core, not yet a deployed agent: no production model adapter, project tools, Cloudflare Durable Object persistence, browser, or sandbox executor is connected yet.

## Mission lifecycle foundation (implemented)

- Pure, deterministic mission projection reducer with strict state transitions.
- Optimistic version and monotonic sequence checks reject stale/concurrent events.
- User chat messages can be appended without changing or cancelling an active mission.
- Explicit input-satisfied and approval events; pausing while waiting cannot bypass those gates.
- Cancellation and ambiguous execution use separate states; ambiguous outcomes require reconciliation.

The reducer is not a durable event store. Atomic persistence, durable leases, cross-worker idempotency, approval permit enforcement and recovery remain unconnected.

## Reality experiment foundation (implemented prototype)

- Seeded discrete arena with snapshot/restore, event traces and deterministic replay.
- Experiment 001 reproduces a repeated oil-ignition exploit, evaluates three candidate configurations against frozen checks and emits SHA-256 trace/state digests.
- The concrete arena adapter exposes world creation, actions, observations, scenarios and metrics without prematurely creating six generic adapter frameworks.

Run with `npm run experiment:001`. This is a toy discrete model—not a real physics engine, production game runtime, durable experiment store or verified promotion/rollback system. See [Experiment 001](docs/experiments/experiment-001.md) for scope and limitations.

## Evidence ledger foundation (implemented adapter)

- Typed evidence records append through the existing SHA-256 chained RunJournal; no second journal or sequence allocator is introduced.
- Optional HMAC-SHA256 binds evidence fields and digests to a caller-managed shared key. Unsigned or unverifiable evidence is never described as authenticated.
- Experiment 001 can record its baseline and candidate trace digests through the same ledger.
- Experiment 001 now delta-debug minimizes the reproduced exploit sequence and reports whether a one-minimal counterexample was established.
- Integrity, shared-key MAC verification, semantic validity and evidence sufficiency are reported separately.

This is currently an in-memory integration. Durable Cloudflare storage, managed key custody/rotation, independent signer identity and release authorization are not implemented. See [Evidence Ledger](docs/security/evidence-ledger.md).
