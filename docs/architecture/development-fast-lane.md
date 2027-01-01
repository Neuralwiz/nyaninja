# Fast, safe development and verification

## Goal

Deliver a verified improvement through one short-lived work branch and one pull request against `main`, without weakening the release boundary. Verification is proportional to the changed contract. Stale runs should not occupy runner capacity. Cloudflare still deploys only an eligible main commit whose authoritative checks passed. Later documentation-only commits can legitimately leave the deployed runtime tag behind main; compare changed paths and deployment evidence before diagnosing drift.

## Default integration model

- `main` is the stable production branch. Create a short-lived work branch from current `main` and open one pull request against `main`.
- `development` is retained and is no longer a mandatory intermediate. Do not open a second promotion pull request from `development` to `main` for new work.
- Use the single active maintainer integration lane defined in [Branch governance](branch-governance.md). Queue unrelated work; do not create another PR merely because a different capability is involved.
- Never force-push `main` or `development`, rewrite published history, or push while a production migration is only partially applied.
- Keep commits narrow enough to revert independently. Prefer one behavior change plus its tests and documentation over a broad mixed commit.
- After every code commit, inspect the exact SHA, CI run, changed-path-triggered checks and Cloudflare deployment status. Do not infer success from a previous SHA.
- Classify required checks with `scripts/verification-scope.mjs`. `scripts/deliver-change.mjs` produces the delivery receipt. GitHub administration stays behind that receipt; merge and production deploy still need authorization.

## Progress measurement

Report verified product change, not pull-request count:

- time from identified problem to verified improvement;
- number of real problems solved in the session;
- share of time spent on code and verification versus administration;
- cost per verified improvement.

Missing timing, cost or verification evidence stays `not_run`.

## Capability maturity and integration debt

Treat implemented but unused or unverified capabilities as integration debt. Report the highest evidenced maturity for each material capability:

1. Implemented: source and contract exist.
2. Integrated: a real consumer uses the contract.
3. Executed: exercised in the intended environment.
4. Verified: independent evidence confirms the intended behavior.
5. Empirically valuable: a reproducible comparison demonstrates material benefit.

Do not infer a higher level from a lower one. Missing evidence remains not_run. Prefer closing an existing integration or verification gap over adding another subsystem. Record current maturity and blockers in the active integration PR, not in duplicated status documents. This is a development discipline, not a new runtime or release gate.

## Three verification levels

1. **Fast check after every patch.** `scripts/run-fast-check.mjs` and the CI `fast` job run diff hygiene, syntax and tests bound to the changed files. This is feedback, not a merge or production claim.
2. **Integration check before merge.** The CI `verify` job runs the full unit suite and Bubblewrap. Docker, Worker bundle, repair acceptance, mission acceptance and Chromium proofs run only when the classified files require them.
3. **Production gate.** `scripts/await-github-ci.mjs` waits for the exact `main` commit and the required workflows for that change. `scripts/deploy.mjs` keeps the existing safety checks, then verifies Cloudflare `/health` for that same SHA.

A slow CI or deploy is reported as a pending delivery, never as finished.

## Verification tiers

| Change surface | Required verification |
|---|---|
| Documentation only | Markdown/link review; no test or deployment run |
| Pure module / business logic | Fast check, then full `npm test` and CI integration checks. Skip Docker, repair/mission acceptance and Chromium unless those contracts changed. |
| Mission, Runner, journal, policy, approvals, persistence or evidence | Full CI plus focused adversarial, replay, lease and migration tests |
| Studio UI | Studio reliability proof. Studio checks are not repeated inside Browser Game Proof. |
| Browser, gameplay, assets or visual/runtime evidence | The matching Chromium proof, including the relevant desktop/mobile paths |
| Worker routing / HTTP environment boundary | Full CI and focused Worker API contract tests. Run a Chromium proof only when the browser-facing contract or browser executor changes. |
| Wrangler config, DO bindings/migrations, deployment or secrets | Full CI, container image pin verification, Dockerfile validation when container files changed, dry-run bundle inspection, deployment gate, then live `/health` and representative production smoke |

The comprehensive Browser Game Proof is deliberately not a generic test for every Worker API refactor or Studio edit. The artifact/browser contract module (`src/runner/artifact-browser-contract.mjs`) remains in its path filters because it constructs the Browser Run probe and playable-artifact events. Worker API unit/contract tests remain in the required CI suite. If a Worker API change alters a browser-exposed contract, include the relevant browser proof explicitly before declaring it release-ready. Laboratory Dockerfile validation runs when `container/` or the CI workflow itself changes.

## Queue and runner efficiency

- CI and Browser Proof use per-ref concurrency with `cancel-in-progress: true`: a newer commit supersedes an obsolete run on the same ref. Never cancel a run merely to hide a failure; the newer SHA must receive its own required checks.
- Documentation-only changes are ignored by the CI workflow. Cloudflare's build policy already skips docs/test-only changes, so they normally do not enter the production build queue. If a test-only fix unblocks an earlier failed release, follow the manual exact-SHA recovery procedure in [Production Worker operations](../operations/production-worker.md).
- Browser Proof is the expensive, end-to-end tier. It runs for relevant browser/game paths. Studio reliability owns Studio browser checks. Neither proof starts from an unrelated Worker API, Operator-loop or `package.json` change. Run a proof manually for cross-cutting changes that warrant it.
- Do not add a second full `npm test` run to Cloudflare Builds. `scripts/await-github-ci.mjs` requires the exact-SHA primary `verify` check and evaluates the latest applicable main workflows; a failed additional workflow blocks deployment. Cloudflare performs bundle/deploy work only after that gate.
- If a main commit changes no files, GitHub starts no workflow. After a short grace period the deploy gate accepts that unchanged tree. A documentation-only main commit also starts no verify workflow; after the same grace period the gate binds to the nearest ancestor whose production-relevant files changed and still requires that ancestor's exact-SHA checks. A commit that changed runtime files still fails closed when its verify workflow never appears.
- Do not start overlapping manual deploys or rerun a stale commit. The deploy verifier must confirm HEAD equals latest `origin/main` and production cannot move backwards.
- Prefer cached, pinned dependencies and existing CI artifacts. Do not add new workflows or external services unless they reduce total queue time or materially improve isolation/evidence.

## Safe modularization of `worker-api.mjs`

Refactor by stable responsibility boundaries, not arbitrary line counts:

1. HTTP edge and request parsing.
2. Route dispatch and response/SSE protocol.
3. Runtime composition and dependency wiring.
4. Tool registry and capability binding.
5. Mission/Commander bridge.
6. Browser and web-agent adapters.
7. Game/asset adapters.
8. Repair and verification orchestration.

Each extraction must preserve public exports, route behavior, authorization order, request limits, SSE event shape, idempotency keys and error semantics. Move one seam at a time; keep compatibility re-exports only while callers migrate. Add contract tests at the seam before moving implementation. Avoid a new router, registry, journal, Mission engine or second executor.

## Current modularization progress

One existing cohesive extraction is `src/runner/artifact-browser-contract.mjs`: URL construction, browser inspection program generation, artifact inspection summarization, playable-artifact event validation, and build-event-to-SSE status projection now live outside `worker-api.mjs`. Existing imports from `worker-api.mjs` remain compatible through named re-exports. Existing Worker API tests continue to exercise these public contracts. Other extracted seams include GitHub project routes, chat policy, chat HTTP contracts, chat system-prompt composition (`src/runner/chat-system-prompt.mjs`), repair-control HTTP primitives (`src/runner/repair-control-http.mjs`), the chat HTTP/SSE handler (`src/runner/chat-http-handler.mjs`) and project-memory/activity projections.

Chat composition now lives in `src/runner/chat-runtime.mjs`. That module owns `runNyaNinjaChat`, binds the existing HTTP/SSE handler, and exports `handleXaiChat`. Project preview and artifact HTTP live in `src/runner/project-preview-http.mjs`. Binary asset digest and sandbox hydration live in `src/runner/project-binary-assets.mjs`. Owner finance, bot-registry, workspace-read and project-memory HTTP live in `src/runner/owner-project-http.mjs`. `worker-api.mjs` keeps route dispatch, live-run host admission, and the existing named re-exports. Chat still enters through `handleXaiChat`. Durable continuation of a committed Mission runs remaining tasks without replaying chat and without a second Operator or runtime. The live asset-set and art-bible status events use the existing activity projection instead of an unbound helper. Game turns receive 1–3 compact guidance chunks from the Mission contract. The full game-production corpus stays a reference library and is not dumped into the per-turn system prompt. Website production guidance is included only when the current turn or bound project needs it.

Capability discovery uses a derived projection over the existing ToolRegistry (`src/core/capability-projection.mjs`). Bounded chat scopes register only the tools that scope can offer. The execution Durable Object stub is bound on first use (`src/runner/lazy-execution-agent.mjs`). Unambiguous authorized reads may start as the existing Operator `initialInspection`; uncertainty stays with `runAgent`. Checkpoint, budget and completion-guard decisions now live in `agent-checkpoint-runtime.mjs`, `agent-run-budget.mjs` and `agent-completion-guards.mjs`. Adaptive ranking reuses that same projection, classifies argument and environment failures separately from a disproven tool, and can compact outbound schemas after the primary tools. Identical Mission intelligence inputs reuse a digest-bound snapshot.

## Mission / Runner / Verification convergence

The intended lifecycle remains one Mission and one evidence lineage:

`Mission plan -> Policy authorization -> durable task claim -> Runner execution -> immutable result/receipt -> independent verification -> Mission settlement`

- Mission owns plan identity, dependencies, approvals and task lifecycle.
- Runner executes only the exact authorized task under its immutable plan/task/claim identity.
- The journal records bounded lifecycle transitions; it is not a second result store.
- Verification evaluates the exact artifact/result digest and records the verifier identity.
- Unknown, stale, expired or unbound outcomes remain unknown/blocked; never replay side effects blindly.
- Runner Bridge remains an adapter to the same Mission contract, not another task engine.

## Release reporting

Every implementation update should report:

- exact commit SHA and files changed;
- checks passed, failed, skipped and still running;
- whether the full Browser Proof was required and run;
- whether Cloudflare built/deployed that exact SHA, or whether the change is intentionally excluded by build path filters;
- live `/health` tag and smoke result;
- known maturity boundaries and next concrete step.

A green unit suite is not a browser proof. A successful build is not a production deployment. A deployment is not proof that the product behavior is correct.
