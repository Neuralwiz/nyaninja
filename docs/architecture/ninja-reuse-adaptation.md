# Reusing Ninja capabilities in NyaNinja

This is an adaptation map, not a second architecture. NyaNinja remains the source of truth for runtime, project state, mission execution, assets and verification. Ninja is a source of proven ideas and selectively portable logic; its modules must not be copied wholesale across incompatible runtimes.

## Applied adaptation

### Artifact-bound game acceptance

Ninja's `src/game-candidate-gate.mjs` and `src/repair-proof.mjs` enforce a critical invariant: a green result is valid only for the exact source/artifact revision that was tested, and owner acceptance must not silently change while a candidate is repaired.

NyaNinja already has stronger Cloudflare-native building blocks for this:
- owner-grounded `game-requirement-contract` with a digest;
- signed build artifacts and SHA-256 artifact manifests;
- `artifact-playtest` and `game-claim-ledger`;
- `summarizeProjectOutcome` as the final delivery gate.

The missing cross-check was that a build's embedded claim ledger had to identify the exact artifact digest from that same build. `summarizeProjectOutcome` now fails closed with `GAMEPLAY_EVIDENCE_ARTIFACT_MISMATCH` when a game ledger is missing its expected schema, has an invalid artifact digest, or names another artifact. A mismatched ledger cannot produce a passed gameplay result or a preview-ready outcome.

### Exploration-only artifact play

Ninja's browser game agent contributes the next invariant: a bounded allowlisted input sequence can look for a reaction, and that look can never become a pass.

`src/adapters/game/artifact-exploration.mjs` derives a fixed play profile from the owner goal, rotates keys when the page fingerprint does not change, and refuses any action outside the key and control allowlist. The owner's raw sentence is not copied into the plan or the receipt. `runArtifactExploration` opens the signed artifact in the existing Browser Run session, reads the live page, clicks one visible start control when the page shows one, then sends one allowlisted key at a time. A later step does not click that control again. `project_build` runs that lane for a game artifact, and `explore_signed_artifact` can run it again. The receipt stays `verdict: exploration_only` and `verification: not_run`. `summarizeProjectOutcome` and the "speltestat" answer check ignore it, so it cannot satisfy or cancel the gameplay contract. Studio shows the reaction count on the playtest board without marking the game proven.

This lane does not replace `gameplay_probe_artifact` or the claim ledger.

Regression coverage lives in `test/artifact-exploration.test.mjs` and `test/worker-api.test.mjs`.

## Reuse selectively

| Ninja capability | NyaNinja counterpart | Decision |
|---|---|---|
| `game-candidate-gate.mjs` — immutable owner acceptance and source-bound evidence | `game-requirement-contract.mjs`, `artifact-playtest.mjs`, `game-claim-ledger.mjs`, `summarizeProjectOutcome` | Adapt the invariants, not the Ninja-specific paths or receipt schema. Artifact/ledger cross-binding is now enforced. |
| `game-browser-agent.mjs` — bounded exploratory inputs, allowlisted keys/controls, stagnation avoidance | `artifact-exploration.mjs`, `artifact-playtest.mjs`, `artifact-gameplay-probe.mjs` | Adapted as `explore_signed_artifact`. The receipt stays `exploration_only` and cannot replace the claim ledger or `gameplay_probe_artifact`. Ninja's preview origin and page object are not copied. |
| `game-repair-cycle.mjs` — A/B repair cycle, baseline preservation, explicit candidate promotion | `repair-agent.mjs`, `candidate-selector.mjs`, `change-capsule.mjs`, Mission DAG, Durable Object stores | Preserve the A/B and no-blind-promotion semantics. Do not copy its Node filesystem, Ninja SQLite tables, or `build-app` dependencies into the Worker runtime. |
| `game-skeptic.mjs` — bounded adversarial input checks | `reality/game-skeptic.mjs`, `game-skeptic-ratchet.mjs`, `artifact-playtest.mjs` | NyaNinja already has an evidence-bound implementation and proof workflow. Reuse scenarios only after mapping them to NyaNinja's artifact and receipt contracts. |
| `game-art-direction.mjs` — role-based art direction and animation clip expectations | `game-art-bible.mjs`, `game-asset-set.mjs`, asset animation sequence/runtime, R2 asset store | Reuse vocabulary and production checklists where they fill a real gap. Do not create another asset registry, style bible, or generation job engine. |
| `game-asset-plan.mjs` / `game-asset-dna.mjs` — brief-derived role demand, unique silhouettes, inventory-before-generation | `game-asset-plan.mjs`, `game_asset_plan`, existing inventory, art bible and `game_asset_generate_set` | Adapt the planning invariants only. Demand follows the owner brief; genre fallbacks, stock enemy pairs and world-template packs are not production defaults. Do not copy Ninja Game Bible, Vault, Asset Studio storage or a second asset registry. Source: Ninja `74e0d348326542cc99519e1c717c904483ec071c`. |
| `game-spec.mjs` structural distance (`gameSpecStructuralDistance`, `compareGameSpecDiversity`) | `game-structural-intelligence.mjs`, `game_register_requirements`, `game_inspect_project` | Adapt Jaccard comparison of mechanics, verbs and semantic components to NyaNinja requirement contracts and inspector signals. Advisory only. Missing evidence stays unknown. Continuation and genre labels are not novelty penalties. Do not copy Ninja Game Spec runtime, repair prompts or diversity thresholds. Source: Ninja `74e0d348326542cc99519e1c717c904483ec071c`. |
| `asset-raster-core.mjs` pixel Doctor — edge contrast, chroma bleed, bounds utilization | `game-asset-inspection.mjs` / `game_asset_inspect` | Adapt the measurements into the existing inspect path. Raster cutout/trim/outline already live in `game-asset-raster-tools.mjs`. Do not copy Vault Doctor storage. |
| `chat-asset-intent.mjs`, `public/asset-factory-core.js`, `asset-glb-core.js`, `asset-skin-core.js`, `asset-viewport.js` — standalone chat models, rigged GLB factory, inspection and WebGL preview | `src/core/chat-asset-intent.mjs`, `src/core/creature-graph.mjs`, `src/core/chat-asset-produce.mjs`, `src/core/chat-asset-bind.mjs`, `src/assets/factory/*`, `demo/studio/asset/*`, existing project asset inventory | Adapted from Ninja `74e0d348326542cc99519e1c717c904483ec071c`. Chat intent, factory sculpting, GLB parse/skin and the viewport are reused. Ninja Vault, Asset Studio shell and a second registry are not copied. Storage stays on the project coordinator and `GAME_ASSETS`. Creature Graph is a NyaNinja compiler onto the factory recipes, not Ninja's 2D `creature-graph.mjs`. Using a stored model rebinds that exact hash into the open game workspace; it does not copy Ninja Vault promotion. |
| `memory-nervsystem.mjs` — derived traces and crystallized recurring patterns | `project-memory.mjs`, `mission-memory.mjs`, durable journal | Potential future addition: derived, revisable lessons separated from owner-authored facts. Never let inferred traces overwrite owner decisions or become permissions. |
| `browser-mission-loop.mjs` — bounded browser mission progress and stagnation recovery | `page-agent.mjs`, `browser-tools.mjs`, mission scheduler and durable run host | NyaNinja already owns the Browser Run control plane. Port only a proven missing strategy, not another browser session or policy stack. |
| `reality-loop-self-attack.mjs`, `self-test-loop-guard.mjs`, `game-visual-quality.mjs` — judge attack, repeated-failure rotation, visual review without a numeric score | `src/reality/product-reality-loop.mjs`, `src/adapters/browser/product-flow-probe.mjs`, existing `project_build` | Adapt the invariants into the product loop. Do not copy Ninja's reality-loop runtime. Source: Ninja `74e0d348326542cc99519e1c717c904483ec071c`. Planka design/Playwright overflow and interaction-state checks at `99eb54cdfbaf9853d67f9ad0ec07db67e5f61513` inform visual identity fingerprints; pixel goldens are not reused. |

## Guardrails for future ports

1. Keep one project identity, one canonical journal, one mission/task graph and one asset namespace.
2. Keep Cloudflare execution in NyaNinja's Worker, Durable Objects, R2 and configured repair sandbox. Ninja modules that depend on local Node filesystem or Ninja-only bindings need an explicit adapter before reuse.
3. Preserve the owner's original goal and requirement digest across every repair candidate. A candidate may improve implementation, never rewrite acceptance.
4. Bind every gameplay claim to the exact artifact SHA-256 it observed. A later build or source edit makes earlier evidence stale.
5. Keep exploratory browser actions separate from deterministic verification. Exploration can find issues; only the existing independent verifier and artifact-bound tests can authorize a pass.
6. Reuse existing NyaNinja components before adding a new module. No parallel asset store, repair engine, browser agent or memory system.

## Current source references

- Ninja: `src/game-candidate-gate.mjs`, `src/game-repair-cycle.mjs`, `src/game-browser-agent.mjs`, `src/game-art-direction.mjs`, `src/game-skeptic.mjs`, `src/memory-nervsystem.mjs`, `src/chat-asset-intent.mjs`, `src/game-spec.mjs`, `public/asset-factory-core.js`, `public/asset-viewport.js`.
- NyaNinja: `src/core/game-requirement-contract.mjs`, `src/adapters/game/artifact-playtest.mjs`, `src/core/game-claim-ledger.mjs`, `src/core/game-quality-director.mjs`, `src/reality/game-skeptic.mjs`, `src/repair/repair-agent.mjs`, `src/repair/change-capsule.mjs`, `src/core/project-memory.mjs`.
