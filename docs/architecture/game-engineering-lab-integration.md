# Game Engineering Lab — integration plan

Status: implementation contract and repository integration map. This document describes the next end-to-end slice; it does not claim that the full loop is already live.

## Product decision

Game creation is the first demanding vertical domain for NyaNinja's general discovery and engineering architecture. The Game Engineering Lab is **not** a second agent runtime, game template engine, journal, asset registry or verifier. It is a Mission workflow composed from existing capabilities.

The user-facing loop is:

`intent → inspect → contract → plan → build → run → play → observe → diagnose → experiment → verify → compare → promote`

Every stage is a Mission task and emits evidence into the existing Mission journal. The current project revision, asset manifest, build artifact and runtime session must remain explicitly bound together.

## Existing foundations found in main

| Capability | Existing implementation | Correct use / boundary |
|---|---|---|
| Genre and production guidance | `docs/architecture/game-production-standard.md`, `src/core/game-production-guidance.mjs`, `src/core/game-art-bible.mjs` | Derive the game contract from the user's intent; never silently substitute a genre/template. |
| Requirements and gameplay contract | `src/core/game-requirement-contract.mjs`, `src/core/gameplay-contract.mjs` | Define measurable objectives, controls, state snapshots and proof obligations. |
| Asset pipeline | `src/core/game-asset-pipeline.mjs`, `src/core/game-asset-set.mjs`, `src/core/game-asset-animation-sequence.mjs` | Version and hash-pin assets; asset changes invalidate dependent build/render evidence. |
| Build/runtime adapters | `src/adapters/game/godot-web-build.mjs`, `src/adapters/game/godot-web-runtime.mjs` | Build and run only where the adapter declares support and has passed conformance. |
| Real browser playtest | `src/adapters/game/artifact-playtest.mjs`, `src/adapters/game/artifact-gameplay-probe.mjs`, `scripts/run-browser-game-proof.mjs` | Drive the exact built artifact with bounded scenarios and capture state/screenshots. |
| Quality decision support | `src/core/game-quality-director.mjs`, `src/core/game-claim-ledger.mjs`, `src/core/game-project-inspector.mjs` | Rank next actions against owner-defined objectives; never infer fun or quality from a preview alone. |
| Matched simulation experiments | `src/reality/world-experiment-protocol.mjs`, `src/core/world-experiment-tool.mjs` | Compare bounded candidate mechanics in the deterministic arena only. |
| Ecosystem experiments | `src/reality/ecosystem-world.mjs`, `src/core/ecosystem-experiment-tool.mjs` | Explore population/resource dynamics only when the question fits that model. Simulation evidence is not gameplay proof. |
| Adversarial evolution | `src/reality/experiment-001.mjs`, `src/reality/experiment-001-repair-evaluator.mjs`, `src/reality/repair-from-exploit.mjs` | Preserve reproducible exploit → counterexample → repair → frozen-evaluator proof as a narrow self-repair precedent. |
| Mission orchestration | `src/core/mission-task-graph.mjs`, `src/core/mission-task-scheduler.mjs`, `src/core/mission-task-dispatcher.mjs`, `src/core/mission-task-workspace.mjs` | Use the existing Mission DAG, leases, workspace and journal. Do not add a parallel job engine. |

## Critical integration gap

The repository already contains meaningful pieces of a game lab. The gap is not a lack of another “AI game agent”. The gap is a **single Mission graph that carries the same immutable identities and proof obligations through every adapter**.

The current deterministic World Experiment Protocol explicitly covers a small discrete arena, not a general game/physics engine. Ecosystem experiments are a separate simplified resource model. Neither can prove real-player behavior, visual quality, balance or fun. Those claims require the browser playtest and appropriately designed human/telemetry evidence.

Likewise, a source inspection or a successful npm plan is not a built game. Build, artifact, runtime, browser and gameplay verdicts must remain separate.

## Canonical Mission task graph

The Mission Compiler should create tasks from the user's game contract, then schedule only tasks whose dependencies and permits are satisfied:

1. **inspect** — capture baseline commit, project tree, engine/toolchain, existing assets, current build and runtime state.
2. **contract** — freeze genre, player fantasy, core loop, camera, controls, first playable objective, non-goals and measurable acceptance criteria.
3. **design** — create/refresh art bible, scene plan, mechanic model and asset requirements. These are proposals until bound to the contract.
4. **assets** — generate/import assets into the existing asset pipeline; record content digests and license/provenance metadata where available.
5. **build** — invoke a capability-conformant engine adapter in an isolated runner; produce a content-addressed artifact and build receipt.
6. **runtime** — launch that exact artifact; record runtime fingerprint, URL/session identity and health.
7. **playtest** — run bounded, versioned scenarios against that exact artifact; collect state snapshots, screenshots, input traces and failures.
8. **diagnose** — map observations to contract objectives; separate facts, hypotheses and unknowns.
9. **experiment** — create competing candidates only for falsifiable hypotheses. Freeze baseline, scenarios, evaluator and holdout before execution.
10. **verify** — run protected tests and an independent verifier outside candidate control. Verify artifact/evaluator/holdout digests and evidence freshness.
11. **compare** — compare candidate against baseline on discovery evidence, then evaluate the selected candidate on sealed holdout. Never select using holdout results.
12. **promote** — create an integration candidate only after all required gates pass; deployment remains a separate policy decision.

Tasks 1–8 form the first useful end-to-end release. Tasks 9–12 add iterative optimization only after the artifact-bound playtest loop is reliable.

## Evidence contract

Every evidence record must bind, as applicable:

- mission ID, project ID, task ID and parent task;
- baseline commit and candidate revision/digest;
- asset manifest digest;
- engine adapter identity/version and conformance receipt;
- build artifact digest and build environment fingerprint;
- runtime instance/session identity and runtime fingerprint;
- playtest scenario version, seed, inputs and observation digest;
- evaluator identity/version/digest and holdout-set identity;
- producer and verifier identities, timestamps and limitations.

Verdicts stay dimensioned: source, asset, build, runtime, browser, gameplay, visual, performance, security and deployment. Missing, stale, unsupported or ambiguous evidence is `not_run`, `unknown` or `inconclusive`, never success.

A screenshot is visual evidence, not proof of correct gameplay. A game-state snapshot is an observation, not proof that the game is enjoyable. A simulation result is scoped to its model. A SHA-256 digest proves identity of bytes, not truth of a claim.

## First implementation slice

Build one real vertical slice before expanding the science engine:

- Start from one existing non-fixture game project; preserve its genre and current project identity.
- Inspect and freeze the project baseline and its asset manifest.
- Produce one runnable browser artifact through the real engine adapter.
- Run a short fixed desktop + mobile playtest against that artifact.
- Attach every build/runtime/playtest receipt to the same Mission and artifact digest.
- Have an independent verifier reject stale receipts, mismatched artifact digests, missing scenarios and tampered evidence.
- Repair one observed gameplay defect, rebuild, and repeat the same scenarios against baseline and candidate.
- Report exactly what was run and what remains unverified.

Acceptance requires a single project, a single Mission lineage, no unrelated generated projects/assets, reproducible artifact identity, and a clear separation between observed and verified claims.

## Cost-aware model strategy

Keep model calls out of deterministic evaluation. Use local Ollama/Qwen or another low-cost provider for bounded planning/repair experiments when available; use deterministic tools for schema validation, simulation, hashing, replay and scoring. Route only tasks that genuinely need stronger reasoning to a paid provider. Record provider/model, token/cost estimate and actual spend per task. If a provider is unavailable or budget is exhausted, pause with an explicit reason rather than silently switching to a weaker model and claiming equivalent quality.

## Non-goals and safety boundaries

- No new parallel Mission engine, journal, asset store, memory database or verifier.
- No self-modification of protected tests, evaluator, holdout data, policy or release rules.
- No autonomous production deployment from a game-quality score.
- No “fun”, “balanced”, “stable” or “discovered” claim from synthetic simulation alone.
- No unbounded candidate generation; budgets cap candidates, seeds, scenarios, runtime, artifacts and model spend.
- No automatic project duplication; candidate variants live under one Mission lineage and have explicit parent identities.

## Exit criteria for the Game Engineering Lab

The Lab is considered integrated only when one Mission can recover after interruption and complete inspect → contract → asset → build → runtime → playtest → diagnose → repair → independent verify, with all receipts bound to the same exact artifact lineage. Until then, describe the Lab as partial and report each adapter's conformance status honestly.


## Verified implementation already present in main

A closer source-level pass found that part of the end-to-end loop is already implemented more concretely than the initial map suggests. Do not rebuild these components:

- `src/runner/game-proof-integration.mjs` provides a game finish guard, detects writes after the latest build, requests a closing retest, binds the answer policy to the claim ledger, and appends the final test protocol.
- `src/adapters/game/artifact-playtest.mjs` accepts an explicit artifact digest, executes bounded browser scenarios, and evaluates the resulting claim ledger against that digest.
- `src/adapters/game/godot-web-runtime.mjs` probes the Godot Web runtime first, then delegates gameplay to the shared artifact playtester with the exact manifest artifact digest. If runtime startup is not proven, gameplay remains `not_run`.
- `src/adapters/game/godot-web-build.mjs` validates the workspace files, selected runtime target and conformance-pinned toolchain before producing a build plan.
- `test/game-proof-integration.test.mjs`, `test/godot-web-build.test.mjs` and `test/godot-web-runtime.test.mjs` cover significant parts of these contracts.

This changes the immediate engineering priority. The first artifact-bound build → runtime → browser-playtest chain is not merely a design proposal; substantial code and tests already exist. The next step is to verify the **production composition path**: prove that the actual `project_build` tool uses the selected Godot adapter and shared playtester, that its receipts reach the same Mission settlement/journal, and that recovery preserves artifact identity. Do not claim this is end-to-end production-proven solely from unit tests.

### Next proof gates, in order

1. Trace the registered `project_build` tool from registry composition through adapter selection, isolated runner execution, artifact storage and playtest.
2. Trace the resulting build and gameplay receipts into the Mission journal and final answer/finish guard.
3. Add one integration test that exercises the real composition path with a deterministic fake runner/browser, asserting the same artifact digest at build, runtime probe, playtest, ledger and settlement.
4. Add interruption/recovery coverage between build and playtest, and between playtest and settlement. Recovery must resume or reconcile the same artifact; it must not silently rebuild or bind stale evidence.
5. Run the existing full CI and the new integration test. Only then call this vertical slice integrated.

The implementation should reuse the existing tool registry, Mission dispatcher, runner executor, artifact manifest, claim ledger and settlement path. Any missing link should be fixed at that seam rather than introducing another orchestration layer.


### Confirmed remaining adapter seam

The current `project_build` registration in `src/runner/worker-api.mjs` calls `runNinjaBuildPlan`, captures the resulting artifact, performs Browser Run inspection, and invokes `runArtifactPlaytest` on the exact artifact digest. That is a real, substantial web-game build/playtest path.

However, the presence of `createGodotWebBuildPlan` and `runGodotArtifactPlaytest` does **not** mean the production `project_build` tool currently selects and executes Godot. The inspected registration does not call those Godot adapter entry points. Godot must therefore remain marked as an available adapter implementation with an unproven production composition path until that wiring and its runner toolchain are implemented and tested. Do not label every game build as a Godot build.

This narrows the next implementation milestone further: preserve the proven existing web-game path, and add an explicit, capability-gated Godot route through the same artifact store, browser runtime, playtester, Mission journal and settlement. Selection must be based on the detected project/toolchain and a trusted conformance receipt—not a model-authored string or a genre guess. If the required runner or export template is unavailable, return a structured `not_run`/blocked result; never silently fall back to another engine.
