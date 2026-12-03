# Current-state audit

Snapshot: main at `ee4f0fda826f996fd8b17ff6d388548fee56c4b1` (2026-12-03), including the Core–Adapter–Product boundary slice. Earlier baseline references are historical; see CI and Self-repair proof runs linked from the repository Actions page.

## Implemented and exercised

| Capability | Current evidence | Boundary |
|---|---|---|
| Provider-neutral Operator loop | `src/core/agent-loop.mjs`, unit tests | No production model provider or durable Operator journal adapter |
| Mission lifecycle projection | `src/core/mission-state.mjs`, tests | Pure reducer, not durable event store |
| Run journal and Evidence Ledger | `src/core/journal.mjs`, `src/core/evidence-ledger.mjs` | In-memory store; hashes/MACs do not prove semantic truth |
| Experiment 001 | deterministic world, attack evolution, minimized counterexample | Toy discrete model; no real game physics |
| Closed repair acceptance | `npm run repair:acceptance` | Controlled fixture, deterministic candidates, temporary promotion/rollback |
| Model-generated self-repair proof | Ollama model, Bubblewrap, fresh-VM verification, temporary Git CAS/rollback | Narrow route-segment acceptance scenario; not general production autonomy |
| Runner Bridge | `src/runner/runner-bridge.mjs`, lifecycle/security tests | Durable store adapter and control-plane transport now exist in source; no runner process or production sandbox is deployed |
| Cloudflare repair control plane | `wrangler.jsonc`, Worker API, per-project SQLite DO, role-separated credentials | Requires secret provisioning and first deployment; no live endpoint claimed |
| Model-driven repair orchestration | `src/repair/repair-agent.mjs`, digest-pinned evaluator contract in `src/repair/bubblewrap-executor.mjs` | Candidate invocation is contract-driven and the trusted evaluator is loaded from the exact bytes matching its SHA-256; only the route-segment evaluator exists today, so there is still no general project test/build/runtime evaluator |
| Change Capsule | baseline/evaluator/patch/candidate evidence digests | Candidate selection only; no real-project Git promotion/deploy |
| Reality Vision core | `src/reality/visual-evidence.mjs` | Evidence contracts and pixel heuristics; no live renderer/browser capture or VLM adapter |
| CI | Node tests, repair acceptance, genome JSON, source syntax | Does not prove deployed Worker, runner, browser or production repair behavior |

## Repair control-plane security boundary

- Operator, runner and verifier use separate credentials; runner/verifier credentials map identities to unique bearer secrets.
- The Worker bounds JSON bodies, validates project/job identifiers, uses no-store responses and routes each project to one SQLite-backed Durable Object.
- The Durable Object is the only holder of the receipt-signing key and persists job transitions using the existing Runner Bridge and atomic store adapter.
- Job-scoped runner capabilities remain distinct from runner enrollment credentials.
- The HTTP API is transport/control-plane code. It does not execute candidate code or claim a sandbox boundary.

## Remaining production gates

1. Configure and deploy the Worker with secrets; verify the live Worker and SQLite DO migration.
2. Provision an ephemeral Linux runner that authenticates with its own identity, checks out the pinned source commit, materializes only the authorized workspace, and never receives provider/GitHub/Cloudflare secrets.
3. Connect the runner to the existing Bubblewrap executor (or a Cloudflare Sandbox adapter) with network deny-by-default and enforced CPU/memory/process/time/output limits. The executor now accepts a digest-pinned host-side evaluator contract (`candidateContract`, `createCases`, `verifyResults`) and invokes the declared candidate export generically; evaluator modules are imported from the exact verified bytes and cannot use relative imports.
4. Store candidate artifacts outside the runner, verify their SHA-256 on upload/download, and bind immutable object references into receipts.
5. Run the independent verifier in a separate ephemeral environment, not in the candidate runner.
6. Demonstrate a repair against a real project source/test tree; require frozen tests, build/runtime checks and explicit evidence statuses.
7. Only then add Git CAS promotion, post-promotion verification and exact rollback to the production path.

Every unexercised stage remains `not_run`; Worker health is not evidence of runner readiness or repair success.


## Core–Adapter–Product boundary status

- `schemas/adapter-contract.schema.json` and `src/core/adapter-contract.mjs` define and validate a domain-neutral adapter declaration.
- The existing toy `createArenaAdapter()` declares the contract and is exercised by unit tests.
- This is declaration validation only. There is no general adapter registry, process-isolated plugin loader, production browser adapter or independent conformance attestation yet.
- The validator lives in the existing Core owner and has no product/domain imports. The repair write policy protects it from candidate edits.
- Internal Studio and external Reality Verification Engine are intended to use the same Core contracts; neither external packaging nor tenant-isolated shared learning is implemented.
