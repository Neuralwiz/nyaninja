# Development focus: general autonomous engineering core

Status: active product strategy  
Effective: 2026-12-21 (Europe/Stockholm); aligned 2026-12-25 (Europe/Stockholm)  
Baseline `main` at original decision: `790dba972bf2c3852e1384b9625ee12493277962`  
Alignment baseline: `main` `999a26b2dc64fccaaa7a4c4a2b8b10db0c0bddc0`

## Decision

Keep one shared Autonomous Engineering Core. Creative construction, web production, repository stewardship and application intelligence are applications of that same Operator, Mission, policy, journal, evidence and verification path. They are not separate engines.

Pause robotics and new specialist product surfaces unless a change is required to keep the shared runtime, CI or production Worker healthy. Preserve existing code, fixtures, Durable Object data and project workspaces.

This is a reuse-and-connect program, not a greenfield intelligence rewrite. Do not add a second Operator, Mission engine, journal, project registry, memory database or speculative planner.

The later product direction is recorded in [Autonomous development north star](autonomous-development-north-star-2026-12-24.md). That note does not create a second queue or a second intelligence system.

## Active product outcome

An owner should be able to give NyaNinja a real engineering objective in chat and get a coherent, resumable mission that:

1. binds project identity and conversation context;
2. builds a reality picture from source, receipts and workspace state;
3. plans adaptively without restarting verified work;
4. chooses only available, permitted tools;
5. executes through terminal, GitHub, workspace and WebAgent capabilities;
6. verifies independently before claiming success;
7. detects stagnation, changes strategy and resumes after interruption;
8. retains durable working memory and verified lessons for later turns.

The shared chat surface must stay fast, minimal and professional. The owner should not need to understand leases, journals, Durable Objects or capability bindings to get work done.

## Application surfaces of the same core

Creative construction, Asset Studio, 3D / Blender delivery, web production and repository stewardship may proceed only as applications of the existing Operator, Mission scheduler, Laboratory, Asset DNA, Studio and verification path. Missing capabilities fail closed. Procedural primitives must not silently replace professional organic geometry.

## Paused surfaces

Keep these modules, routes, Studio panels and tests in the repository. Do not extend them unless a change is required to keep the engineering core, CI gates or production Worker healthy:

- robotics / robot lab product expansion;
- new specialist domains (finance expansion, legal, habitat labs, and similar) beyond what already protects the shared runtime;
- game-only specialist engines that would compete with the shared Mission path.

Browser Game Proof and related fixtures remain available as regression gates when a shared contract they cover changes.

[Genesis Forge](../architecture/genesis-forge.md) is a designed future track. It does not authorize a second runtime.

## Canonical chain to finish

Reuse the existing path. Repair and connect gaps; do not invent parallel stages.

| Stage | Canonical home | Current authority |
|---|---|---|
| Owner intent | Studio chat → `runNyaNinjaChat` / `chat-policy.mjs` | Source path implemented; live availability requires deployed revision, credentials and smoke evidence |
| Project / Mission identity | Project Durable Object + mission events | Durable when receipt signing and project key exist |
| Context / working memory | Mission events, project memory, `update_plan`, checkpoints | Connected; cross-run lessons still weak |
| Planning | Agent-loop `update_plan` | Production coding planner. Committed Mission DAG remains conditional on bindings |
| Tools | ToolRegistry assembled in chat handler | Filtered by scope, policy and availability |
| Execution | Execution container terminal, workspace CAS, GitHub tools, Browser Run | Connected with workspace-size and grant limits |
| Verification | Receipts, answer policy, engineering finish guard, writeback verify | Independent DAG verifier still unbound in production config |
| Recovery | `chat-mission-recovery`, checkpoints, stall detection, live-run host | Owner-message / grant continuation; alarm auto-resume still open (#134) |
| Learning | Project memory lessons, causal lesson schema, experience consolidation | Observation-heavy; next-mission tool choice still weakly affected |

## Integration gaps (decision baseline; recheck before implementation)

Severity reflects impact on autonomous coding of real repositories, including NyaNinja itself.

| Sev | Gap | Evidence | Repair direction |
|---|---|---|---|
| P0 | Large repos cannot become the 300-file / 4 MiB Studio workspace; own-product work must use isolated checkout + patch/writeback | `durable-object-project-workspace-store.mjs`, `product_source_*`, issue #415 | Keep snapshot import for small empty workspaces; for oversized repos stay on checkout + `product_source_save_patch` + `github_writeback_*` |
| P0 | No completed live self-engineering acceptance with verified PR + CI evidence | issue #415; writeback tools exist on `main` | Finish acceptance on existing tools; update issue text that still claims no PR lifecycle |
| P0 | No end-to-end non-game journal-verified delivery from ordinary chat | issue #59 | One acceptance Mission through the existing Operator path |
| P1 | Intent regex previously missed ordinary defect reports, so coding turns could lose the engineering catalog | `isRepositoryEngineeringRequest` in `chat-policy.mjs` | Classifier now keeps plurals, Swedish inflection and debug questions on the engineering catalog. Live Mission proof of catalog continuity remains `not_run`. |
| P1 | Mission DAG / independent task verifier / Runner bindings absent from production Wrangler vars | `wrangler.jsonc`; `mission-core-integration-map.md` | Leave dark until one #59 acceptance needs them; do not invent a third planner |
| P1 | Alarm does not wake the agent loop after interrupt | issue #134; `chat-live-run.mjs` | Grant-bound alarm continuation on existing host |
| P1 | Cross-run causal lessons hydrate only the current run journal | `causal-learning.mjs`, `journal.mjs` | Persist admitted lessons via existing project-memory `lesson` kind |
| P2 | Chat composition moved out of the Worker entrypoint | `chat-runtime.mjs` owns `runNyaNinjaChat`; `worker-api.mjs` routes and re-exports | Keep one Operator and one `handleXaiChat` contract; continue extracting remaining route handlers without a second runtime |

## Integration-first maturity gates (2027-01-01)

The goal is to use NyaNinja's intelligence rather than continually expand its architecture. These gates refine the existing core focus, not a separate implementation queue. All remain unproven until exact end-to-end evidence is recorded.

1. Computational intelligence: verified method evidence changes an actual algorithm choice on an unseen workload, compared with fixed baselines at equal correctness and measured cost.
2. Creative reality closure: a scene-bound observation leads to an authored intervention, isolated execution and independent verification of the same product; rejected candidates preserve the baseline.
3. Original vertical slice: ordinary Studio chat produces an original playable encounter without silent legacy recipe substitution; verify asset identity, runtime behavior and delivery.
4. Knowledge transfer: verified methods improve a different project without transferring asset identity or inheriting verification.

These are acceptance gates, not permission to add new engines or bypass existing engineering acceptance, security or deployment requirements. Recheck open PRs and current source first. Prefer closing failed checks and proving existing paths over accumulating speculative work.

## Strategy-to-evidence traceability

For each maturity gate, maintain a trace from intended outcome to the actual product entry point, execution adapter, exact artifact identity, independent evaluator and observed result. A passing component test is not a passing maturity gate.

| Gate | Candidate implementation / evidence to inspect | Remaining acceptance |
|---|---|---|
| Computational intelligence | [#963](https://github.com/Neuralwiz/nyaninja/pull/963): method selection and Laboratory execution changes | Unseen workload, actual execution, equal correctness, measured baseline comparison |
| Creative reality closure | [#961](https://github.com/Neuralwiz/nyaninja/pull/961), [#962](https://github.com/Neuralwiz/nyaninja/pull/962): revision-bound feedback and isolated refinement | Ordinary-chat intervention and independent same-product verification |
| Original vertical slice | [#862](https://github.com/Neuralwiz/nyaninja/pull/862): authored geometry planning | Actual original construction, Godot integration and playable delivery |
| Knowledge transfer | [#963](https://github.com/Neuralwiz/nyaninja/pull/963): method-memory changes | Independent second-project acceptance, no inherited verification |

These PR references are a dated investigation index (2027-01-01), not claims of merged or deployed capabilities. Recheck exact heads and current main before acting. Record successful and failed acceptance receipts in existing evidence locations rather than creating a parallel registry.

## Immediate execution order

Recheck issue state, current source and open PRs before acting on dated gap references. Do not recreate a capability already merged or treat a pending PR as deployed.

1. Lock this focus in README / AGENTS and stop speculative feature expansion.
2. Harden intent → tool catalog continuity for real engineering follow-ups.
3. Measure mission success, duration, cost, tool waste, recovery and verification quality from existing receipts.
4. Close #415 on the existing GitHub writeback path using NyaNinja as the primary test repository under controlled conditions.
5. Prove #59 once writeback and recovery are coherent.
6. Close #134 with grant-bound alarm resume.
7. Polish chat UX so progress is meaningful and infrastructure stays invisible.
8. Keep GitHub `main` → exact-SHA `verify` → Cloudflare Workers Builds → live `/health` aligned; never claim production from a stale tag.

## Measurement contract

Improvements are proven by real Mission runs, not only synthetic unit tests. For each engineering acceptance run record:

- exact Mission / run / source / artifact / evaluator digests where applicable;
- wall-clock duration and settled model/tool cost;
- tool-call count, repeated identical failed calls, and materially different recovery actions;
- interruption → resume without duplicate side effects;
- verification quality: passed / failed / unknown / not_run / needs_human kept distinct;
- whether Studio and authenticated Mission APIs show the same proof projection.

Missing evidence remains `not_run`. Model prose is never success.

## Production path

- Branch of record: `main`
- Integration: one short-lived work branch and one pull request against `main`
- Required deploy gate: exact-head `verify` plus applicable latest main workflows, enforced by `scripts/await-github-ci.mjs`
- Deployer: Cloudflare Workers Builds for Worker `nyaninja-repair-control`
- Live check: `GET /health` tag must equal the deployed commit
- Docs-only commits must not consume CI or create a new Worker version

## Non-goals for this focus window

- New specialist engines, dashboards or prompt-only “intelligence layers”
- Raising workspace quotas to import NyaNinja into the Studio file store
- Merging dirty historical PRs that regress newer Mission/chat contracts
- Treating Browser Game Proof success as engineering-core acceptance
