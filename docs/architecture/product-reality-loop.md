# Product Reality Loop

Status: implemented in source as a connected vertical slice. This document is not production-deployment evidence.

NyaNinja builds websites and web apps through the existing Operator, Mission, `project_build`, Browser Run, journal and evidence chain. The Product Reality Loop uses that same path to treat the built artifact as a product a person can operate: create, persist, complete, filter, navigate, delete, and remain usable at phone and desktop widths.

It is not a second agent, template engine, design scorer or project journal.

## What is connected

1. `workspace_analyze_product_experience` still inspects source. Source inspection is not flow proof.
2. `project_build` builds the exact workspace snapshot and opens the signed artifact in Browser Run.
3. On a website or web-app turn, the current `project_build` path calls `runAdaptiveProductProbe` in `worker-api.mjs`. The older `product-flow-probe.mjs` notes fixture remains a focused regression path, not the general production selector contract.
4. `src/reality/product-reality-loop.mjs` judges the observations fail-closed, isolates failed claims to source lines, and attacks the judge with controlled mutations.
5. `projectFeedback` returns `productReality` to the same Operator. A later workspace revision makes earlier product evidence stale.
6. The progress ledger treats a passed command build with failed or partial product flows as incomplete.

Missing, stale, screenshot-only or build-only evidence stays `not_run`, `partial` or `failed`. A numeric quality or health score is not produced.

## Reference mechanisms adapted, not ported

| Source | Commit | Mechanism kept | NyaNinja destination | Decision |
|---|---|---|---|---|
| Neuralwiz/Ninja `src/reality-loop-self-attack.mjs` | `74e0d348326542cc99519e1c717c904483ec071c` | Attack the judge; a false accept is a verifier defect | `runProductSelfAttack` | Adapt. Do not copy Ninja's loop runtime or receipt schema. |
| Neuralwiz/Ninja `src/self-test-loop-guard.mjs` | same | Repeated identical failure on an unchanged digest rotates strategy, then halts | `createProductLoopGuard` / `planNextProductStrategy` | Adapt into the existing Operator retry path. |
| Neuralwiz/Ninja `src/build-filewise.mjs` | same | Repair the isolated file that owns the failure | `isolateProductRootCause` plus existing workspace CAS edits | Reuse NyaNinja workspace tools. Do not copy Ninja's filewise builder. |
| Neuralwiz/Ninja `src/game-visual-quality.mjs` | same | Visual criteria are a review contract, never a runtime pass or aesthetic score | visual identity fingerprints and design-experiment comparison | Adapt. No numeric visual score. |
| Neuralwiz/planka `tests/design/design.spec.ts`, `tests/e2e/app-design.spec.ts`, `tests/design-yta/kor.mjs` | `99eb54cdfbaf9853d67f9ad0ec07db67e5f61513` | Freeze motion, check overflow at phone and desktop, inspect interaction states | product flow probe and `fingerprintVisualIdentity` | Adapt the regression thinking. Pixel-golden screenshots are not reused; dynamic products keep landmarks, heading, controls, tokens and overflow. |

Ninja and Planka remain reference sources. They are not runtime dependencies.

## Fail-closed product claims

The fixture contract uses observable claims such as `create`, `persist`, `complete`, `filter`, `navigate`, `delete` and `responsive`.

- Persistence requires a real reload.
- Responsive proof requires phone and desktop observations with `overflow: false`.
- A screenshot, a successful build, page errors or a stale artifact digest cannot pass.
- Self-attack mutates a passing observation into screenshot-only, build-without-flows, persist-without-reload, phone overflow, desktop-only, stale digest, page errors and a failed create. Any of those marked `passed` is `VERIFIER_FALSE_ACCEPT`. Rejecting a valid positive control is `VERIFIER_FALSE_REJECT`.

## Visual identity and design experiments

Visual comparison uses an identity fingerprint for one viewport and one interaction state. Dynamic note text is excluded. Overflow drift is a regression. An intended redesign may change identity only when the caller marks `allowIdentityChange`.

Design experiments compare isolated workspaces on measured flows, overflow, contrast issues, requirement gaps and paint timing through the existing `compareExperiment` helper. Candidates that share the baseline workspace, or that are not isolated, stay `not_run`. Promotion still requires independent verification.

## Reproducible fixture proof (not a current test result)

```bash
node --test test/product-reality-loop.test.mjs
node scripts/run-product-reality-loop-proof.mjs --chrome /usr/bin/google-chrome --out artifacts/product-reality-loop
```

The Chromium proof serves the Ateljé Notes fixture, uses it as a user, observes injected persistence, filter, complete, delete and overflow faults, isolates those causes, repairs only the isolated source, independently re-verifies, attacks the judge, reintroduces the persistence mutation, and compares two isolated design identities.

That proof is fixture evidence for the connected chain. It is not a live Operator production run and not a deployment receipt.

## Boundaries

- The original notes probe remains as regression evidence. `project_build` now runs Adaptive Product Intelligence, which discovers live forms and APIs instead of requiring note selectors. See [Adaptive Product Intelligence](adaptive-product-intelligence.md).
- Server-backed products need a reachable `terminal_job` preview at `http://preview.internal/` before persistence and isolation can be proven. A static artifact alone leaves those invariants unproven.
- Live Delegated Intelligence measurement on production `cb620c7f` observed the flawed Ateljé Tasks workspace, then stopped with `COST_CEILING_EXCEEDED` before repair while grant budget remained. See [Adaptive Product Intelligence](adaptive-product-intelligence.md).
- Production deploy still requires the exact-head CI gate. The adaptive probe's feedback is advisory and does not replace independent Mission verification. A local proof or a merged source change is not a live Worker version.
