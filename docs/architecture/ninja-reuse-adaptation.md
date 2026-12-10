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

Regression coverage lives in `test/worker-api.test.mjs`.

## Reuse selectively

| Ninja capability | NyaNinja counterpart | Decision |
|---|---|---|
| `game-candidate-gate.mjs` — immutable owner acceptance and source-bound evidence | `game-requirement-contract.mjs`, `artifact-playtest.mjs`, `game-claim-ledger.mjs`, `summarizeProjectOutcome` | Adapt the invariants, not the Ninja-specific paths or receipt schema. Artifact/ledger cross-binding is now enforced. |
| `game-browser-agent.mjs` — bounded exploratory inputs, allowlisted keys/controls, stagnation avoidance | `artifact-playtest.mjs`, `artifact-gameplay-probe.mjs`, Browser Run/CDP adapters | Useful next enhancement as a separate exploratory lane. It must remain `exploration_only`; it cannot replace the deterministic claim ledger or verifier. Do not copy its hard-coded Ninja preview origin or direct page abstraction. |
| `game-repair-cycle.mjs` — A/B repair cycle, baseline preservation, explicit candidate promotion | `repair-agent.mjs`, `candidate-selector.mjs`, `change-capsule.mjs`, Mission DAG, Durable Object stores | Preserve the A/B and no-blind-promotion semantics. Do not copy its Node filesystem, Ninja SQLite tables, or `build-app` dependencies into the Worker runtime. |
| `game-skeptic.mjs` — bounded adversarial input checks | `reality/game-skeptic.mjs`, `game-skeptic-ratchet.mjs`, `artifact-playtest.mjs` | NyaNinja already has an evidence-bound implementation and proof workflow. Reuse scenarios only after mapping them to NyaNinja's artifact and receipt contracts. |
| `game-art-direction.mjs` — role-based art direction and animation clip expectations | `game-art-bible.mjs`, `game-asset-set.mjs`, asset animation sequence/runtime, R2 asset store | Reuse vocabulary and production checklists where they fill a real gap. Do not create another asset registry, style bible, or generation job engine. |
| `memory-nervsystem.mjs` — derived traces and crystallized recurring patterns | `project-memory.mjs`, `mission-memory.mjs`, durable journal | Potential future addition: derived, revisable lessons separated from owner-authored facts. Never let inferred traces overwrite owner decisions or become permissions. |
| `browser-mission-loop.mjs` — bounded browser mission progress and stagnation recovery | `page-agent.mjs`, `browser-tools.mjs`, mission scheduler and durable run host | NyaNinja already owns the Browser Run control plane. Port only a proven missing strategy, not another browser session or policy stack. |

## Guardrails for future ports

1. Keep one project identity, one canonical journal, one mission/task graph and one asset namespace.
2. Keep Cloudflare execution in NyaNinja's Worker, Durable Objects, R2 and configured repair sandbox. Ninja modules that depend on local Node filesystem or Ninja-only bindings need an explicit adapter before reuse.
3. Preserve the owner's original goal and requirement digest across every repair candidate. A candidate may improve implementation, never rewrite acceptance.
4. Bind every gameplay claim to the exact artifact SHA-256 it observed. A later build or source edit makes earlier evidence stale.
5. Keep exploratory browser actions separate from deterministic verification. Exploration can find issues; only the existing independent verifier and artifact-bound tests can authorize a pass.
6. Reuse existing NyaNinja components before adding a new module. No parallel asset store, repair engine, browser agent or memory system.

## Current source references

- Ninja: `src/game-candidate-gate.mjs`, `src/game-repair-cycle.mjs`, `src/game-browser-agent.mjs`, `src/game-art-direction.mjs`, `src/game-skeptic.mjs`, `src/memory-nervsystem.mjs`.
- NyaNinja: `src/core/game-requirement-contract.mjs`, `src/adapters/game/artifact-playtest.mjs`, `src/core/game-claim-ledger.mjs`, `src/core/game-quality-director.mjs`, `src/reality/game-skeptic.mjs`, `src/repair/repair-agent.mjs`, `src/repair/change-capsule.mjs`, `src/core/project-memory.mjs`.
