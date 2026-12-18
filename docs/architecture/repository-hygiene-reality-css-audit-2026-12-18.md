# Repository hygiene, reality observation and CSS audit

Date: 2026-12-18
Audited base: `main` at `c3b6d6e4c031b5088dd206c8b02332ef39faa430`

This is an evidence-led audit and refactoring plan. It deliberately does not delete files or merge modules based on names alone. No production code, runtime behavior, CSS, or deployment configuration is changed by this document.

## Executive findings

1. **The repository already has most of the ingredients for a reality-aware system.** The main gap is composition: browser perception, browser evidence, adapter conformance, runtime selection, workspace state and execution health are not yet one consistently surfaced environment model.
2. **Do not add another independent World Observer, capability registry, scheduler or evidence store.** Build a thin observation/projection layer over existing trusted sources and keep the Mission Core, journal, adapters and policy authoritative.
3. **The main Studio stylesheet has accumulated a second cascade layer.** `studio.css` is 130,295 bytes / 2,583 lines; `experience.css` adds 12,818 bytes / 360 lines and restyles many of the same selectors. The comments in `studio.css` promise one base rule per component, but the live cascade has repeated selector blocks across both files.
4. **Several files that look similar have distinct jobs and should not be merged.** In particular, browser DOM perception, website-map interpretation, immutable reality evidence, game-state gating and multiplayer world sessions are separate responsibilities.
5. **Hardcoded values need classification, not indiscriminate removal.** Safety ceilings and protocol bounds should remain explicit. Environment assumptions, retry policies, timeouts, supported capabilities and quality thresholds should be declared by a versioned profile or measured probe, then bound into receipts.

## 1. Browser and reality architecture

### Existing NyaNinja responsibilities

| File | Current responsibility | Recommendation |
|---|---|---|
| `src/adapters/browser/page-agent.mjs` | Self-contained browser-page program; DOM, shadow-root and frame perception plus typed browser actions. 1,291 lines / about 86 KB. | Keep as a deliberate page-execution boundary. Do not split mechanically: it is serialized into the browser context. Extract only helpers that do not cross that serialization boundary. |
| `src/adapters/browser/website-intelligence.mjs` | Converts browser snapshots into a website map, headings, actions, fields, links, blockers and navigation hints. | Keep as interpretation/projection. It consumes observations; it should not become a second DOM collector. |
| `src/reality/browser-reality-evidence.mjs` | Fenced, provenance-bound browser artifacts; immutable artifact storage and evidence-ledger linkage. | Keep as the trust/evidence boundary. The observer must feed it rather than replace it. |
| `src/runner/browser-tab-scope-store.mjs` | Browser tab/session scoping. | Keep tab identity and scope separate from page content. |
| `src/core/adapter-contract.mjs` + `src/core/adapter-conformance.mjs` | Declared adapter capabilities and independently verifiable conformance receipts. | Make these the canonical capability vocabulary and proof mechanism. Avoid a parallel capability registry. |
| `src/core/runtime-target-selection.mjs` | Selects only among supplied adapters with verified capability evidence and pinned environment/source identities. | Reuse as the execution target selector; feed it measured environment observations. |
| `src/reality/runtime-capture.mjs`, `runtime-capture-ledger.mjs`, `runtime-capture-verifier.mjs` | Bounded game/runtime capture, ledger and evidence verification. | Keep game-specific capture distinct; reuse its digest/provenance discipline. |
| `src/reality/runtime-state-gate.mjs` | Deterministic game-state mismatch, anti-hit and stuck-state signals. | Keep as a domain-specific game gate, not a universal OS/browser observer. |
| `src/runner/world-session-store.mjs` | Multiplayer game rooms, player presence and world objects. | Not a duplicate of environment observation. Do not rename/delete as cleanup. |
| `src/reality/deterministic-world.mjs` and `ecosystem-world.mjs` | Controlled simulation/research environments. | Keep simulation worlds separate from observations of real execution environments. |

### What to learn from Ninja and Planka

- `Neuralwiz/planka/src/webagent/world-state.ts` defines a compact, bounded, privacy-conscious observation, a diff between observations, monotonic timestamp handling, and a step-state journal.
- `Neuralwiz/Ninja/src/browser-world-state.mjs` explicitly documents that it was adapted from Planka's world-state. It extends that idea with host and URL policy, redaction, visible/interactable state, browser content summaries, media state and blocked-action reasons.
- `Neuralwiz/Ninja/src/runtime-observer.mjs` adds bounded passive browser telemetry: viewport, event counts, frame-loop timing, canvas visibility and uncaught errors. Its assessment is advisory; it does not replace the game verifier or repair policy.
- `Neuralwiz/Ninja/src/terminal-probe.mjs` and `cloudninja-health.mjs` demonstrate real terminal/container checks with validated replies. Their static command set and fixed budgets should not be copied as universal environment assumptions.

**Conclusion:** the Planka idea has already travelled into Ninja. The next NyaNinja step is not to copy either file. It is to adapt the *concepts* into a NyaNinja-owned observation contract that joins existing sources and preserves NyaNinja's stronger Mission/run/attempt/generation fencing and evidence ledger.

### Proposed canonical Environment Observation

Implement this as a projection/service over existing sources, not a second authority:

- **Identity:** project, mission, run, attempt, generation, adapter, environment ID and session/tab/target scope.
- **Observed facts:** platform/runtime version, filesystem/workspace constraints, available bindings, terminal/browser/Git/network support, browser viewport/device traits, process/container health and adapter-specific capabilities.
- **Capability status:** `declared`, `detected`, `conformance_verified`, `unsupported`, `inconclusive`, `not_run`, or `stale`. Never promote a declaration or mere module presence to verified capability.
- **Provenance:** source probe ID, adapter and probe-suite digests, environment digest, timestamp, expiry/freshness, evidence digest and the exact scope observed.
- **Diff:** added/removed/changed facts with monotonic sequence. Late observations must not rewind newer state.
- **Policy:** observations are untrusted data; no observation grants authority. A change to an external system still requires the existing Policy/approval path.
- **Unknowns:** preserve unknown/not-run as unknown. Do not infer success from a missing error, a configured binding or an HTTP 200 response.

This should be composed from browser observations, terminal/container health, workspace preflight, Git provider capabilities, Cloudflare runtime probes and adapter conformance receipts. The API/Studio should expose the same projection and receipt.

## 2. Environment assumptions and hardcoding

Classify every literal before changing it:

- **Keep as hard safety ceilings:** maximum payload sizes, maximum observation count, path restrictions, allowed protocols, secret redaction, maximum retry count and upper timeout bounds. These protect the system even when a profile is misconfigured.
- **Move to named, versioned profiles:** default operation timeout, retry/backoff policy, supported browser features, runtime-specific file/network support, resource budgets and performance thresholds.
- **Measure at runtime:** actual Node/runtime version, browser engine/version, viewport/DPR, sandbox/container readiness, writable paths, network reachability, Git availability, supported APIs and adapter conformance.
- **Never infer:** a module importable in Workers is not proof that its methods work. Cloudflare documents that some Node modules are non-functional stubs and that compatibility behavior depends on the Worker's compatibility date and flags. Probe the actual operation in a bounded test and record the result.

The environment digest should bind the selected profile, compatibility configuration, adapter version, runtime version and probe-suite version. If any of those change, previous conformance evidence must not silently carry over.

## 3. CSS audit

### Inventory

| Stylesheet | Bytes | Lines | Initial observation |
|---|---:|---:|---|
| `demo/studio/studio.css` | 130,295 | 2,583 | Main design system; large and contains repeated selector blocks. |
| `demo/studio/experience.css` | 12,818 | 360 | Later polish/override layer; repeats many selectors from the main stylesheet. |
| `demo/studio/assets.css` | 3,701 | 30 | Highly compressed; mobile rules restate base selectors. |
| `demo/studio/chat/chat.css` | 8,141 | 349 | Relatively isolated chat/activity component layer. |
| `demo/studio/connections.css` | 9,811 | 45 | Highly compressed standalone connections page; has its own token/root declarations. |
| `demo/studio/asset-studio/studio.css` | 14,497 | 32 | Highly compressed standalone Asset Studio stylesheet; its own app shell and token system. |

The Studio page loads `studio.css`, `chat/chat.css`, `assets.css`, then `experience.css`. The latter intentionally overrides earlier styles, but that makes the actual design contract harder to reason about. Repeated selectors include `.starter`, `.starters`, `.home-prompt-title`, `.turn-panel`, `.chat-log`, `.prompt-row`, `.preview-state` and `.studio-header-state`.

### CSS refactor sequence

1. Capture desktop, narrow-mobile and iPhone viewport baselines with the existing Studio browser tests before touching CSS.
2. Reformat compressed CSS first; formatting-only commit, no selector or value changes.
3. Build a selector/declaration inventory and identify exact duplicate declarations versus intentional responsive/state overrides.
4. Move shared values into one token layer. Keep semantic per-surface accents where they genuinely differ; do not force connections and Asset Studio into the Studio palette.
5. Move the durable conversation/home/prompt rules from `experience.css` into their canonical component sections in `studio.css`. Keep responsive/container-query changes in clearly labelled responsive sections.
6. Remove a duplicate only after computed-style and browser screenshot checks show no visual regression.
7. Add a CSS hygiene check that catches accidental duplicate base rules and unapproved raw colors, while allowing documented state, breakpoint and container-query overrides.

Do not combine all six stylesheets into one file. They serve different pages/surfaces. The goal is one source of truth *per design system*, with shared semantic tokens where useful.

## 4. Dead code, overlap and file deletion rules

A filename, low line count or lack of an obvious import is not proof that a file is dead. Before deletion, verify:
- static imports and dynamic imports;
- string-based route/worker loading and HTML asset references;
- package scripts and CI workflows;
- generated/scaffolded output and fixtures;
- tests that import the module directly;
- deployment and migration references.

For suspected overlap, compare exported contracts and call graphs. Merge only when two modules own the same invariant and lifecycle. Keep separate modules when they represent different trust boundaries, execution phases or data lifetimes.

Particular caution:
- `page-agent.mjs` is large by design because the browser program must be self-contained.
- `worker-environment.mjs` is an explicit environment allowlist/projection, not a runtime capability probe.
- `world-session-store.mjs` is game multiplayer persistence, not a browser world observer.
- `web-design-system.mjs` creates tokens and scaffolds external web projects; it is not the Studio stylesheet and is not dead because Studio has CSS files.

## 5. Implementation order and acceptance gates

1. **Inventory gate:** produce a machine-readable import/route/test/asset graph; flag unreferenced files but do not delete automatically.
2. **CSS formatting gate:** formatting-only changes, visual baseline unchanged.
3. **CSS consolidation gate:** one canonical base rule per component; responsive/state overrides are explicit; no unapproved raw colors; desktop/mobile browser proofs pass.
4. **Environment observation contract:** one schema, adapters as sources, existing conformance/evidence as trust anchors; no new scheduler, journal or permissions.
5. **Probe adapters:** Cloudflare Worker/DO, Node/container terminal, Chromium browser, Git/workspace and network. Every probe is bounded, read-only by default and emits a source-bound receipt.
6. **Cross-environment tests:** local Node, Cloudflare Worker/DO, container, Chromium desktop/mobile, browser with site isolation on/off, and restricted/offline network.
7. **Delete/merge gate:** only remove a module after reference-graph proof, replacement tests and an exact PR diff review.

Release rule: all refactors must pass CI on the exact PR head; no production deploy until merged and verified.

## External runtime reference

Cloudflare's current documentation distinguishes supported Node APIs from non-functional stubs and ties compatibility to compatibility dates/flags. This is why environment detection must test actual behavior, not just `import` or `typeof` checks:

- https://developers.cloudflare.com/workers/runtime-apis/nodejs/
- https://developers.cloudflare.com/workers/configuration/compatibility-flags/
- https://developers.cloudflare.com/workers/best-practices/
