# Current-state audit

Snapshot: main at ee8dfd26fa78090b50e96c1b76504b19987595a7 (2026-12-02). CI run 46993584742 completed successfully.

## Implemented and exercised

| Capability | Current evidence | Boundary |
|---|---|---|
| Provider-neutral Operator loop | `src/core/agent-loop.mjs`, unit tests | No production model provider or durable state adapter |
| Mission lifecycle projection | `src/core/mission-state.mjs`, tests | Pure reducer, not durable event store |
| Run journal and Evidence Ledger | `src/core/journal.mjs`, `src/core/evidence-ledger.mjs` | In-memory store; hashes/MACs do not prove semantic truth |
| Experiment 001 | deterministic world, attack evolution, minimized counterexample | Toy discrete model; no real game physics |
| Closed repair acceptance | `npm run repair:acceptance` | Controlled fixture, deterministic candidates, temporary promotion/rollback |
| Runner Bridge | `src/runner/runner-bridge.mjs`, lifecycle/security tests | Provider-neutral queue/lease/receipt state machine plus SQLite Durable Object storage adapter; no deployed runner process or production sandbox |\n| Model-driven repair orchestration | `src/repair/repair-agent.mjs` | Model and sandbox adapters are interfaces; no live provider or production executor |
| Change Capsule | baseline/evaluator/patch/candidate evidence digests | Candidate selection only; no Git promotion or deploy |
| Reality Vision core | `src/reality/visual-evidence.mjs` | Synchronized evidence contracts, contact sheets, telemetry and pixel heuristics; no live renderer adapter |
| CI | 93 Node tests, repair acceptance, genome JSON, source syntax | Does not prove runtime/browser/deployment behavior |

## Reality Vision contract

- Multi-pass packets reject tick, timestamp and dimension mismatches.
- Event capture waits for two pre-event frames and three post-event frames around the exact event frame.
- Contact sheets are 3×2; original frame digests and offsets are retained.
- Telemetry is bounded and tick-bound.
- Pixel diagnostics are deterministic; stuck suspicion requires sustained movement input plus both low position delta and low pixel delta.
- Reference comparison binds anchor, baseline and candidate and rejects mismatched scene/camera/seed/viewport.

Not implemented: Three.js/Rapier debug renderers, 2D engine adapters, browser screenshot acquisition, image artifact persistence, VLM critic, or promotion gates consuming visual evidence.

## Repair agent trust boundary

The model may propose structured exact-match edits only. Each edit binds to the original file SHA and must target an allowed path. Candidate workspaces are temporary and do not modify the source checkout. A trusted executor must run the frozen evaluator and return the exact evaluator digest. No host-execution fallback exists.

Not implemented: live model adapter, Cloudflare Durable Object runner store and authenticated polling endpoint, ephemeral execution runner, deny-by-default egress enforcement, artifact transfer/storage, independent holdout service, atomic Git promotion, and real-project end-to-end repair with rollback. Temporary directories and Node permission flags are not treated as production isolation.

## Release gate before enabling writes or production deployment

- Cloudflare sandbox execution with strict filesystem/process/resource limits and deny-by-default network egress.
- Credentials remain in the Worker; the sandbox receives no ambient provider or GitHub secrets.
- Durable Runner Bridge/job, evidence, checkpoint and artifact storage outside the ephemeral runner.\n- Authenticated runner enrollment/polling and one-time capability delivery; never expose claim-next as an unauthenticated public endpoint.
- Restart/replacement recovery that replays a recorded job specification, never a blind side-effect retry.
- Independent frozen evaluator and holdout, evaluator digest pinning, and tests for test tampering.
- Git compare-and-swap promotion, post-promotion verification, and verified rollback.
- Real project repair demonstrated end-to-end before any production deploy.

Status labels must continue to distinguish source/unit, build, runtime, browser/visual, and deployment evidence. Anything not exercised remains `not_run`.
