# Deep code audit — 2026-12-15

## Scope and evidence standard

This first deep pass mapped the complete Git tree (647 entries) and inspected the production Worker entrypoint, the large Worker API composition module, core runtime/agent loop, task graph and dispatcher, runtime target selector, model gateway, Worker environment allowlist, game requirement/guidance modules, Wrangler bindings, relevant tests and the current architecture/capability documentation.

This is a code-path audit, not a claim that every file was line-by-line reviewed or that every feature is deployed. Findings distinguish a concrete implementation defect from an architectural connection that is documented as incomplete. CI and live production status are tracked separately.

## Changes in this audit branch

### 1. Asset-operation policy was internally inconsistent

The Worker counted both image generation and image editing against the same per-run counter, while naming the counter an image/generation limit. The comments and model-facing tool description also said six attempts while the code and tests enforced twelve operations. This made the limit difficult to reason about and could mislead the model about available budget.

The branch now:
- moves the per-run limit into `src/core/game-asset-run-policy.mjs`;
- exposes optional operator-owned limits through the explicit Worker environment allowlist;
- keeps hard ceilings at 12 total operations and 6 failed provider attempts; operator configuration can only lower them;
- disables paid asset tools for the run when optional policy configuration is malformed, without failing ordinary chat;
- counts generation and edit as asset operations, exposes neutral `assetOperations*` fields, and retains the old `images*` response fields as compatibility aliases;
- emits operation metadata while retaining the existing generation metadata for current clients.

### 2. Failure accounting had an asymmetric reservation boundary

Generation reserved project budget before entering its `try/catch`, so a rejected reservation consumed a per-run operation slot. Editing performed reservation inside its `try/catch`, but counted preflight failures and reservation failures as failed provider calls. The two paths therefore treated equivalent failures differently.

The branch now uses a shared, tested reconciliation function:
- preflight or reservation failure releases the operation slot and does not increment provider-failure count;
- a provider request that fails releases the slot and increments the bounded failed-attempt counter;
- once the provider returns an asset, the operation remains consumed even if later persistence fails.

This is accounting only; it does not retry an uncertain provider request.

## Gameplay verification was over-constrained to six built-in mechanics

The gameplay probe schema, verifier and both activity projections previously used the same six-name allowlist: movement, combat, collision, progression, score and restart. A project-specific mechanic such as fishing, crafting, stealth or spellcasting could be dropped before evidence reached the UI, or rejected by the verifier. Worse, unknown names fell through to the progression evaluator in the verifier.

The audit branch removes the fixed-name gate:
- mechanics now use a bounded open-vocabulary identifier (up to 24 per probe);
- the six existing built-in evaluators remain explicit, with their current semantics;
- unknown mechanics are preserved but remain `not_run` unless a trusted code-side evaluator is registered;
- trusted custom evaluators receive source-owned snapshots and must return bounded structured evidence to pass;
- evaluator code cannot come from model output or project files;
- both activity sanitization and replay preserve valid custom mechanic IDs.

This expands the contract without inventing generic success rules or weakening the independent verification boundary.

## Browser playtest had closed and duplicated input/frame catalogs

The gameplay probe exposed a smaller keyboard set than the autonomous playtester, which manually added missing letters and digits. This meant a project-authored control such as J, K, C or I could work in one test path but be rejected in the other. The playtester also used its built-in frame-label priority list as an allowlist, silently discarding screenshots from project-authored scenarios when their labels were new.

The audit branch centralizes a finite safe key catalog shared by both paths (all letters and digits plus non-destructive navigation keys; F12, Meta, Ctrl/Alt and browser navigation remain excluded). It also treats the built-in frame labels as no longer authoritative: any validated project frame label is retained within the existing 14-frame cap. Built-in labels can remain preferred in future ranking without excluding custom evidence.

## Game-production guidance contained hidden mandatory genre recipes

Although the guidance already declared an open-vocabulary design contract and a “no universal gameplay blueprint” principle, several later sentences contradicted it. A generic playable slice required player input, challenge, collision, objective progression, win/loss and restart even when those concepts did not belong to the requested experience. The asset brief implied hero/enemy/UI/VFX categories were mandatory. Social-world guidance prescribed a hub with exactly 2–3 destinations and a cooperative/creative activity.

The audit branch removes those hidden defaults:
- the playable slice is derived from the owner's actual interaction loop; optional mechanics and states are added only when they belong to the design;
- scene count, camera, avatar, world scale and interface are derived from the project rather than forced into a single-scene/player-camera layout;
- asset roles are limited to what the experience actually needs;
- social-world topology, hub presence, destination count and cooperative activities are chosen from the owner brief, not a fixed recipe;
- proof objectives are derived from the implemented social loop and actual network/moderation capabilities.

Safety/privacy guardrails and truthful evidence requirements remain deterministic. This is not permission to invent mechanics or weaken verification; it removes product-shape assumptions while retaining the security and proof boundaries.

## Sprite animation runtime had a fixed action-state hierarchy

The standalone sprite animator accepted arbitrary animation keys, but silently imposed `run -> walk` and `hurt -> hit` aliases, a fixed idle/walk/attack/hit/death priority ladder, and a special terminal `death` rule. That made a non-character animation system (fishing, crafting, casting, UI transitions, environmental states) inherit RPG assumptions.

The audit branch makes the runtime genuinely project-defined: state IDs are bounded but open-vocabulary; aliases are supplied explicitly by the project; optional per-animation `priority` and `terminal` metadata define interruption behavior. With no metadata, states have no hidden priority or terminal semantics. Tests cover custom states, explicit aliases, interruption and terminal behavior.

## Browser gameplay probe had a hardcoded restart UI and keyboard-only interaction gate

The gameplay probe's restart action guessed a handful of element IDs and English/Swedish button labels. It also rejected every scenario without a keyboard press, even when the project was button-driven or menu-based. This was a product-shape assumption in a supposedly project-adaptive probe.

The audit branch now:
- supports exact accessible-name targets for visible enabled buttons and role=button controls;
- keeps the semantic restart action only as an explicit `data-nyaninja-action="restart"` / `data-action="restart"` hook;
- rejects ambiguous or missing controls instead of guessing;
- does not accept arbitrary CSS selectors or project-supplied JavaScript;
- treats a validated click as a real interaction for evidence completeness, so button-only games can be probed without inventing keyboard controls;
- keeps wait-only scenarios invalid because they do not exercise an interaction.

This preserves the browser security boundary while removing framework IDs and localized label lists from the probe.

## Production guidance still contradicted the new project-defined animation runtime

The runtime no longer assumes RPG state names or built-in interruption rules, but the model-facing production guidance still instructed it to create `idle/walk/attack/hit/death`, silently alias `run/hurt`, and make `death` terminal. The procedural sprite guidance also listed a fixed RPG animation set. That would have reintroduced the old assumptions at generation time.

The same guidance still described a six-call image ceiling even though the shared policy now enforces 12 total generation/edit operations and six failed provider attempts. It also prioritized a hero/enemy pair and used the first hero/enemy sprite as the art-style anchor.

The guidance and regression tests now match the implemented runtime and budget contract: project-defined state IDs, explicit optional transition policy, 12 operations / six failed provider attempts, and an art anchor selected from the actual game brief. Source discovery guidance now describes the relevant control/update loop and domain logic without assuming every game has a player, combat or collisions.

## Artifact exploration still classified genres into fixed key recipes

The exploration runner converted owner wording into one of six hardcoded profiles (platformer, shooter, ARPG, puzzle, exploration or general), each with a predetermined key order and objective vocabulary. It also guessed a start button from English/Swedish labels. That duplicated the old genre-template behavior after the game design and animation contracts had already become project-defined.

The runner now uses one genre-neutral exploration policy. Its bounded safe key set is derived from the shared keyboard catalog (excluding focus/modifier keys), while start/continue clicks require an explicit `data-nyaninja-action` or `data-action` hook. Localized labels and genre keywords no longer select controls or key sequences. The raw owner goal is not returned or embedded into browser code. Exploration remains explicitly `exploration_only`; this change does not weaken the separate gameplay claim ledger.

## The feature-claim ledger inferred mechanics from genre words and adjacent concepts

The fallback claim catalogue was broader than its proof rules: it inferred keyboard movement from genre names such as RPG/shooter/arcade, treated any mention of loot as a pickup request, treated generic menus as pause menus, and confused progression `levels` with world areas. It also inferred that enemies must be defeatable whenever combat or enemy nouns appeared. The game-intent gate itself used a short genre list, so some less common game forms could be missed.

The compatibility ledger now asks for explicit movement/control language, explicit defeat language, pickup/collection language and pause language; progression levels no longer count as world areas. Its game-intent gate recognizes broader game concepts such as interactive stories, puzzles, simulations and virtual worlds without mapping them to a fixed mechanic recipe. Project-specific requirements continue to use the typed project-claim path. This makes the fallback ledger less likely to invent work the owner never requested.

## Asset spend reservations were fixed in code and quality auto could exceed the reserved maximum

The per-call reservation values were constants inside the chat worker, even though provider pricing can change. The image API also accepted `quality=auto`, which means the selected output tier is not bounded by the fixed medium-quality reservation. That weakens the preflight spend guarantee even though actual usage is reconciled after the call.

The run policy now accepts operator-owned `GAME_ASSET_GENERATION_RESERVATION_USD` and `GAME_ASSET_EDIT_RESERVATION_USD` settings. They may raise the conservative defaults (USD 0.08 / 0.09) up to a bounded USD 2 ceiling, but cannot lower the defaults. Malformed or unsafe values invalidate the optional asset policy, so paid asset tools are not offered for that run. Automatic quality selection is disabled until a trustworthy quote can be reserved; low and medium remain explicit. Tool descriptions report the actual configured reservation rather than stale hardcoded prose.

## High-priority integration gaps found

### A. Runtime target selection is a tested policy module, not a production dispatch path

- `src/core/runtime-target-selection.mjs` implements an engine-neutral, evidence-gated selector.
- `test/runtime-target-selection.test.mjs` tests selection, proof pins and fail-closed behavior.
- `docs/architecture/adaptive-runtime-target-selection.md` explicitly says production adapter composition and end-to-end build dispatch are not wired.
- The production runtime and Worker API do not currently import this selector.

This is a real missing connection, not a reason to add another engine registry. The next safe step is to compose the actual available adapters and their conformance evidence through the existing build/Runner path. Until then, the selector must not be described as choosing an engine in production.

### B. The Agent Model Gateway is exported but not connected inside this Worker

- `src/runner/agent-model-gateway.mjs` exports a Cloudflare `WorkerEntrypoint`.
- `src/runner/agent-model-contract.mjs` validates a bounded xAI chat-completions payload.
- `src/runner/worker.mjs` re-exports the gateway, but the current `wrangler.jsonc` has no service binding for it and the production chat path constructs the Responses API adapter separately in `worker-api.mjs`.
- The contract has a unit test, but no dedicated gateway integration test in the current test tree.

This may be intended for an external Worker service consumer. It should not be deleted or wired into the production chat path until the intended consumer and protocol are confirmed. The immediate cleanup is to label this as an isolated service boundary and test its actual deployment/consumer contract before claiming provider abstraction.

### C. The Worker API composition module remains a large coupling hotspot

`src/runner/worker-api.mjs` is approximately 494 KB and owns HTTP routing, chat run composition, tool registration, browser/game/asset integration, repair orchestration and long system guidance. `test/worker-api.test.mjs` is approximately 221 KB and includes source-text assertions in addition to behavioral tests.

The repository already has a safe extraction plan in `docs/architecture/development-fast-lane.md`. This audit did not perform a broad mechanical split: moving code without extracting and testing each dependency seam risks changing authorization order, SSE protocol, idempotency, cost gates or tool behavior. The next extractions should follow that plan, starting with pure projections and then one capability registration boundary at a time.

## Hardcoding classification

Not every constant is a defect. The review separates:

- **Policy ceilings:** request/body bounds, concurrency caps, retry ceilings, approval rules, protected-path checks and hard cost limits. These should remain deterministic and below the model. Some may be operator-tunable only within a compiled safe range.
- **Provider configuration:** xAI model IDs and endpoints are explicit current provider choices, not creative templates. Multi-provider selection requires a trusted provider catalog and equivalent contract verification; model-authored provider names must never choose executable providers.
- **Domain heuristics:** `isGameWorkIntent()` uses a small lexical alias list to catch terse game-only requests. It does not choose a template or engine; the game design contract preserves open-vocabulary genre language. Replacing this with another fixed genre catalogue would make the problem worse.
- **Creative guidance:** conditional slot/social/game quality guidance is domain guidance, not a predetermined game template. It must remain conditional on owner intent and observed project evidence.

## Repository integration hygiene

At the audit snapshot, the open PR set includes several separate Mission/Agent Collective and hardening branches. PR #125 targets a non-main integration branch (`agent-collective/verified-agent-runtime`), while PRs #130 and #133 separately target main; #99, #101 and #103 report non-mergeable status. These should be reconciled by dependency and exact-head CI before merging; merging them by creation order or closing them solely for tidiness would risk dropping useful work.

PR #135 is also separate and unmerged. This audit branch starts from main commit `921c3306f27157a77853fe8f7bbe87e57d52a515`; it intentionally does not silently absorb the Mission Supervisor or other draft branches.

## Next review slices

1. Complete exact-head CI for the asset-policy/accounting changes.
2. Review and reconcile the open PR dependency graph and branch ancestry.
3. Add a tested production adapter-composition seam for runtime target selection, without introducing a second build system.
4. Extract pure Worker API projections and capability registration seams with route/SSE/authorization contract tests.
5. Audit the remaining hardcoded values by category; only move true operator policy to bounded configuration. Keep security and evidence invariants deterministic.
