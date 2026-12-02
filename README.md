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
