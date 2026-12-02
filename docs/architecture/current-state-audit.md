# Current-state audit

Snapshot reviewed: main at cb5184e3500523c06ab7acaac92dae17f73d6c6d (2026-12-02).  
This is a source review, not a fresh execution of the test suite.

## Implemented in this snapshot

| Area | Evidence in this repository | Status |
|---|---|---|
| Provider-neutral orchestration loop | src/core/agent-loop.mjs | Partial |
| Explicit tool registry | src/core/tool-registry.mjs | Partial |
| In-memory run journal with sequence and SHA-256 chain | src/core/journal.mjs | Partial |
| In-memory idempotency store | src/core/agent-loop.mjs | Partial |
| Approval hold for external-risk tools | src/core/agent-loop.mjs | Partial |\n| Pure mission state reducer | src/core/mission-state.mjs | Implemented projection logic; no durable store |
| Bounded loop, tool-call and timeout policy | src/core/agent-loop.mjs | Partial |
| Repository genome inventory script | scripts/genome-scan.mjs | Implemented as local inventory utility |
| Source tree integrity manifest | src/integrity/, scripts/integrity.mjs | Partial; local filesystem utility |
| CI unit test, syntax and genome JSON checks | .github/workflows/ci.yml | Implemented workflow definition |

## Not connected / not implemented

- Production model provider adapter and model routing.
- Durable Cloudflare Durable Object persistence for mission, journal and idempotency state.
- Atomic sequence allocation and append-if-absent across concurrent isolates.
- Project repository adapter and safe file-edit tools.
- Durable mission event store, cross-worker sequence allocation, resume recovery and cancellation reconciliation (pure reducer exists, persistence does not).
- Durable project write leases and fencing tokens.
- Tool input validation against a real JSON Schema implementation.
- Capability permits bound to exact action payloads and atomically consumed by executors.
- Approval resume/reconciliation flow.
- Production execution sandbox with enforced filesystem, process, network, CPU, memory and secret boundaries.
- Browser/runtime adapter and screenshot/evidence artifact storage.
- ProductTwin extraction, persistence and revisioning.
- Candidate workspaces, frozen experiment contracts and independent holdout verification.
- Evidence-backed memory and experiment learning.
- Deployment adapter, post-deploy verification and verified rollback.

## Code-level risks to address before connecting real tools

1. **Memory-backed state is not durable.** Restarting the process loses journal and idempotency rows. Do not connect real write/external tools until durable storage semantics exist.
2. **Journal append is only locally serialized.** The in-process promise tail does not guarantee atomic sequence allocation across isolates or concurrent instances. Storage must provide compare-and-swap or a single-writer Durable Object boundary.
3. **Timeout is not cancellation proof.** Aborting an AbortSignal does not guarantee the provider/tool stopped. A timed-out side effect may still complete. Preserve unknown and reconcile before retry.
4. **Approval is a hold, not a full workflow.** The loop returns awaiting_approval, but this snapshot does not implement a durable approval record, permit consumption, resume or post-action receipt.
5. **Idempotency is process-local.** A Map cannot prevent duplicate execution across restarts or workers.
6. **Tool schema is descriptive only.** ToolRegistry exposes inputSchema, but the loop does not validate arguments against it before authorization/execution.
7. **Tool outputs need security shaping.** Bounded JSON serialization is not redaction. Secrets, personal data and hostile tool output need classification, redaction and provenance before entering model context or journal.
8. **Run context is not yet bounded end-to-end.** Tool inputs and outputs have local bounds, but accumulated messages/history need explicit token/byte budgets and retention policy.
9. **Journal hashes are not signatures.** A local hash chain detects accidental/tampered content relative to a trusted tip; it does not authenticate the producer or prevent an attacker with store access from rewriting the entire chain.
10. **Policy is an injected callback.** Correctness depends on the adapter and the executor. A model-facing tool definition or an authorization response alone cannot enforce OS-level isolation.

## Release gate before enabling writes

Do not expose write-capable project tools until all of these are true:
- Durable idempotency with atomic reservation and recovery of started actions.
- Durable mission journal with monotonic sequence and concurrency control.
- Executor-enforced path allowlists and protected paths.
- Process sandbox with resource limits and no ambient secrets.
- Explicit network egress policy.
- Typed tool input validation and output redaction.
- Approval permit bound to exact arguments, scope, expiry and idempotency key.
- Tests for restart, concurrency, timeout-after-side-effect, replay, path traversal, symlink escape, secret leakage and policy denial.

## Important distinction

The current foundation is worth extending: it already establishes the provider-neutral loop and truth-oriented journal vocabulary. It must not be presented as an autonomous coding agent, secure sandbox, durable mission engine or production-ready execution system yet.
