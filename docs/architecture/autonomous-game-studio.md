# Autonomous Game Studio — VOWROT quality floor and production architecture

Status: **reference extracted; NyaNinja production integration not yet implemented**  
Reference: `Neuralwiz/vowrot` at `0b19795a14debd1e4a47ce83d4ee1ee480e5807a`  
Target: `Neuralwiz/nyaninja`

## Decision

NyaNinja must create original games from first principles, at a quality level comparable to or better than the user's VOWROT project. VOWROT is a **quality benchmark**, not a game template. It must not turn into a fixed genre pack, prefab catalogue, copied project, or mandatory static asset library.

The benchmark data lives in `benchmarks/vowrot/quality-floor.json`. It pins the exact reference revision and records concrete design anchors, implementation caveats, asset-pipeline techniques and the evidence required for a defensible comparison. Its combat numbers, palette and camera are specific to VOWROT. They are not universal defaults for unrelated games.

## 1. Repository audit

### VOWROT — what is actually present

The pinned VOWROT revision contains:

- A detailed game bible in `VOWROT.md`, including a distinctive player fantasy, core loop, encounter progression, numberless HUD/readability rules and a deliberately scoped vertical slice.
- `CORRUPTION.md` and `CONFESSOR.md`, which make progression, fairness and boss behavior explicit rather than leaving them to visual improvisation.
- `assets/tokens/vowrot.tokens.json`, the source of truth for palette, camera, combat frame data and corruption tuning.
- A Godot 4.7 GL Compatibility project with a playable arena scene, player, Kneeler enemy, First Confessor boss, hitstop, controls, audio and HUD/corruption scripts.
- A real art-preparation pipeline at `tools/pipeline/build_assets.py`, with source art, deterministic raster processing, transparency cleanup, pose extraction, pivot alignment, layer separation and image readability measurements.
- Headless harness entry points in `arena.gd` for screenshots, map captures, boss captures, frame checks and focused behavior checks.

The project metadata explicitly calls the current build a **greybox milestone**. The repository has more implementation than a bare concept document, but this audit does not certify the full eight-room design as a finished release. NyaNinja must import and run this exact pinned revision before claiming it has independently played or benchmarked it.

### Important VOWROT quality lessons

1. **Mechanics are authored as contracts.** Windup, active, recovery, hitstop, input buffering and invulnerability are explicit and measured.
2. **Readability is part of game logic.** Threat, damage class and state changes are communicated by silhouette, timing, animation, audio and world response—not by adding more HUD numbers.
3. **Fairness is specified.** The corruption design states what may never happen, when control can be taken, how it is telegraphed and what counterplay remains.
4. **Boss design reuses player knowledge.** The Confessor turns the player's own attack timings against them, then changes the moral objective in its final phase.
5. **Art is a pipeline, not a prompt.** Source images are transformed, aligned, separated into usable layers and checked for contrast/readability before entering Godot.
6. **Performance and clarity are designed together.** The arena code contains explicit engine-native sorting, rendering choices and harness checks rather than relying on a screenshot as proof.

### Ninja — what is worth carrying forward

The current `Neuralwiz/Ninja` tree contains substantial prior work:

- `game-asset-dna.mjs`: derives a shared visual identity and role-specific silhouette, motion, combat and material constraints from the game/world brief and seed.
- `game-asset-plan.mjs`: derives required asset roles from the game plan, assigns deterministic per-world identity and records how each asset is used.
- `asset-vault-store.mjs`: immutable content-addressed asset bytes, hashes, provenance, licenses, Doctor receipts, logical identity and versions.
- `asset-studio-images.mjs` + `asset-image-providers.mjs`: server-side Google/xAI image generation, provider routing, cost estimates, reference-image edits, Vault storage, read-back hash verification and project bindings.
- `game-browser-agent.mjs`: bounded exploratory browser actions and an optional decision callback.
- `game-playthrough.mjs`, `game-visual-quality.mjs`, `vision-assess.mjs`, `game-skeptic.mjs` and related tests: deterministic probes, visual findings and source/artifact-bound game QA.

The useful design principle is **infer demand from the game, create only what is needed, preserve exact asset identity, and prove that the runtime loaded it**.

Do not port Ninja's fixed 4×4 sprite atlas, fixed slot lists, finite visual genre profiles, finite rig presets or static world catalog as NyaNinja's game-creation brain. They are implementation shortcuts in the older product, not the desired open-ended capability.

The Ninja image provider is also not a complete art director: the current 2D image path has fixed atlas/tileset layouts and the image-production function processes a bounded slot list. NyaNinja should instead ask the current game design which exact visual objects, views, animation states, resolutions, transparency, pivots, references and runtime formats are required. The output should be a per-game production plan, not a permanent list of genre assets.

### NyaNinja — current capability boundary

NyaNinja already has a good foundation to build on:

- Provider-neutral `runAgent`, explicit `ToolRegistry`, policy authorization, receipts and a hash-chained RunJournal.
- Durable mission/plan infrastructure and project-scoped durable journal/idempotency adapters in source.
- A generic Core–Adapter boundary.
- Reality Vision capture/evidence contracts, a Playwright 2D canvas capture adapter and a generic injected Engine-Xray bridge.
- A Game Skeptic and isolated verifier-ratchet process.

But the repository's own documentation and proof scripts still identify the end-to-end game integration as a **fixture proof**. The Playwright X-ray bridge defaults to `window.__NINJA_GAME__`; it is not a production Godot adapter. There is no current Godot serializer/runner, no connected general game-authoring service, no production VLM visual-critic adapter and no evidence that NyaNinja has played the pinned VOWROT Godot build.

I did not find a source-bound receipt in the currently accessible Ninja/NyaNinja repositories proving a complete autonomous playthrough of this exact VOWROT revision. That historical claim remains unverified until its receipt is recovered or the run is repeated.

## 2. Target architecture: one autonomous production loop

Keep one Operator, one mission, one journal and one evidence chain. Game creation is a capability domain inside that Operator—not a second agent framework.

```text
User intent
   ↓
Game Director — clarify only material ambiguities; derive a game-specific design contract
   ↓
Parallel research + project inspection + technical feasibility
   ↓
Production plan — dependency graph, milestones, budget, engine choice, evidence plan
   ↓
Build vertical slice ─────────────── Asset Director
   ↓                                      ↓
Run in isolated engine ←──── generated/reused assets, exact versions and hashes
   ↓
Active Player + Engine Oracle + Visual/Audio Critics
   ↓
Findings → bounded repair tasks → rebuild → replay
   ↓
Independent Ship Gate → source/build/runtime/visual evidence packet
```

The design and task graph must be generated from the current brief. It must not select from a library of prewritten games. Parallel work is appropriate for independent research, asset production and isolated analysis; shared project writes must be serialized or merged through explicit dependency/CAS boundaries. Model calls do not get to bypass policy, budgets or the mission's durable task state.

### A. Game Director: understand the game before writing it

The Director turns the user's intent into a **game-specific design contract**, including only the decisions that matter for this game:

- Player fantasy, core loop, win/loss/continuation conditions and progression.
- Mechanics, state transitions, physics/collision requirements and input model.
- Camera, spatial composition, world structure, encounter pacing and navigation.
- Character/enemy/boss behavior, telegraphs, hit volumes and animation states.
- Art direction, material/light behavior, UI information hierarchy, sound and accessibility.
- Target devices, runtime, performance budgets and delivery constraints.
- Risks, unknowns, research questions and measurable acceptance evidence.

The Director may ask the user a focused question when a choice materially changes the game. It should not ask the user to select an engine, asset provider, rig or production pipeline when the system can determine that itself.

### B. Parallel research and implementation planning

Research tasks should be created from unresolved technical questions, not a canned genre checklist. Examples include checking current engine APIs, physics behavior, animation import requirements, rendering constraints, platform performance and licensing.

Research results are references, not authority. The Director records source URLs, dates, applicability and confidence, then resolves conflicts before committing the plan. Research, code inspection and independent asset exploration can run concurrently; writes to shared project files need conflict-aware coordination.

### C. Just-in-time Asset Director

Port the **principles** from Ninja's Asset Studio, not its fixed atlas or role catalogue.

For each game, derive a temporary asset demand graph from the actual design and current build:

- What objects need original art?
- Which objects can be procedural, vector, raster, 3D geometry, animation or audio?
- What exact states/frames are required by the implemented mechanics?
- What scale, camera, pivot, silhouette, material, lighting, transparency and file format does the runtime need?
- Which assets should share a reference image or design lineage?
- What can be reused with compatible license and exact hash?
- Which items are blocking the current vertical slice versus optional polish?

Generate a per-game style contract with seed lineage, palette/material/lighting rules, camera assumptions, scale references and negative constraints. A seed is a reproducibility input—not a guarantee that unrelated image-generation calls will produce consistent characters. Cross-asset consistency must be enforced through reference-conditioned generation, explicit identity sheets, visual inspection and runtime comparison.

The xAI Imagine API is a plausible provider. Ninja already contains a server-side xAI/Gemini provider adapter, including reference-image editing, cost controls and hash-verified Vault storage. NyaNinja should implement a provider-neutral image-generation capability, keep keys server-side, meter spend, bound concurrency, persist provider/model/prompt/reference provenance and reject malformed or mismatched output. Do not copy API keys or image bytes into source control or model-visible receipts.

Asset production may run in parallel with code work once the design contract and asset dependencies are stable. Each accepted asset must be immutable and content-addressed; every build must pin the exact version and SHA-256. A planned slot is not a generated asset, and a generated asset is not an asset proven loaded by the game.

### D. Engine adapters: Godot first, engine-neutral core

Godot is the first concrete target because VOWROT is a Godot project. Implement a host-side Godot adapter and runner without importing Godot into NyaNinja's deterministic Core.

The adapter should expose only capabilities it can prove, such as:

- Import/build and headless launch with pinned Godot version and renderer.
- Structured runtime telemetry and deterministic test hooks where available.
- Input injection and state snapshots from the authoritative engine.
- Event-triggered frame/screenshot capture.
- Scene tree, transforms, collisions, animation state and audio events where the engine exposes them.
- Build/runtime logs and exact source/artifact/environment digests.

The runner must be isolated, bounded by time/memory/process budgets, and network-disabled by default. It must not silently run project code on the Worker host. Godot headless simulation and rendered visual capture are separate capabilities and separate evidence.

A VOWROT reference run should be the first adapter conformance target. The runner must import the pinned project, launch its actual scene, execute documented harness modes and capture source-bound results. This validates the adapter against a real project before NyaNinja is asked to create a new game.

### E. Active Player: discover controls and learn behavior

Do not rely on a slow vision model pressing keys at a fixed rate.

Use two bounded layers:

1. **Strategist:** observes meaningful events and periodic snapshots, forms hypotheses about controls/objectives/threats, and chooses the next experiment or subgoal.
2. **Reflex policy:** a small generated, sandboxed policy executes high-frequency input from the current observation/state contract. It is specific to the running game, expires with that build, and can be revised after counterexamples.

Control discovery should be experimental: establish a baseline, vary one input at a time, observe engine state and pixels, repeat promising actions and record confidence. Do not infer a control from a single noisy frame difference. The system should distinguish no effect, delayed effect, state transition, blocked input and unknown.

Curiosity/novelty is useful for exploration, but it is not a success metric. Novel states can be dead ends, exploits or irrelevant animation. The game-specific Director must derive task goals and safety constraints; the Skeptic must independently verify claimed outcomes.

### F. Two independent critics

**Engine Oracle:** checks authoritative state, physics, collision, input response, animation timing, damage, AI transitions, save/load, deterministic replay and invariants.

**Visual/Audio Critic:** evaluates captured gameplay frames, sequences and sound against the game's own art/style/design contract and the VOWROT benchmark where relevant. It should identify specific issues—silhouette collision, visual noise, poor hierarchy, weak impact, inconsistent materials, missing telegraphs—not return an unexplained thumbs-up.

Neither oracle replaces the other. A beautiful screenshot does not prove a playable game; passing collision tests does not prove artistic quality. A model critic's finding is a hypothesis until tied to evidence and checked.

### G. Repair loop and Ship Gate

Every finding becomes a bounded repair task tied to the exact source/build digest. Repairs create a new candidate; they do not mutate the accepted baseline. Replay the failing scenario and the relevant regression set after each repair.

A game can ship only when the user-requested scope has been built and the evidence packet demonstrates:

- Import/build and launch succeeded in the pinned runtime.
- Core player actions respond and the critical gameplay loop is actually exercised.
- No unexplained runtime/console errors or missing required resources.
- Collision, combat and state transitions meet the game's own contracts.
- Representative actual-runtime captures are available and reviewed.
- Visual identity and asset use are coherent; exact loaded asset versions are verified.
- Performance is measured on declared target conditions.
- Blocking findings are fixed and replayed.
- Source, artifact, environment, runner and verifier identities are bound to the evidence.

A scoped vertical slice may be delivered as a slice, but it must never be described as a complete game. Missing tests or captures remain `not_run`/incomplete.

## 3. First implementation sequence

Do this in dependency order; do not jump to a large multi-agent game engine:

1. **Pin and import VOWROT as the reference fixture.** Verify the exact commit, Godot version, import, headless harness, logs and screenshots. Create a source-bound baseline packet. Do not alter the VOWROT repo.
2. **Implement and conformance-test the Godot runner adapter.** Separate headless engine-state evidence from rendered frame evidence.
3. **Build a single real game vertical slice in NyaNinja.** Use the Director to derive a new original brief and plan; do not clone VOWROT's game or hard-code its genre.
4. **Connect one bounded authoring capability.** Let the existing agent loop write project files in the isolated runner workspace, with hash-bound edits and explicit tool authorization.
5. **Connect just-in-time asset production.** Start with xAI image generation behind the provider-neutral capability and existing evidence/Vault boundaries; only generate what the current design actually needs.
6. **Add active self-play and independent critics.** Begin with event-driven observations and bounded control discovery; then add game-specific reflex policies.
7. **Close repair → replay → independent Ship Gate.** Only after this vertical slice is proven should concurrency, richer multi-agent research and broader engine support expand.

## 4. Explicit non-goals

- No static library of genre/game templates.
- No mandatory prewritten sprite atlases, asset slots or character rigs.
- No giant shared asset pack as a substitute for generation.
- No parallel game agent, journal, mission queue, asset registry or proof system.
- No automatic pass based only on screenshots, LLM opinion, generated code or a green unit test.
- No claim that NyaNinja has played VOWROT until a fresh source-bound run or recoverable receipt proves it.

## 5. Current status

| Capability | Status |
|---|---|
| VOWROT source/design/asset audit | **reference extracted** |
| Machine-readable VOWROT benchmark | **added** |
| Ninja Asset Studio principles mapped | **audited; not ported** |
| NyaNinja game authoring tools | **not connected** |
| Godot runner/adapter | **not implemented** |
| xAI image generation in NyaNinja | **not implemented** |
| Active self-play against VOWROT | **not_run** |
| Visual/Audio model critic | **not connected** |
| VOWROT quality equivalence verdict | **not_run** |

The benchmark file is checked by a unit test for provenance and key anchors. That test protects the reference data only; it is not a game-quality pass. The automated Godot reference workflow needs the repository secret `VOWROT_READ_TOKEN`, a fine-grained/read-only credential with Contents read access to `Neuralwiz/vowrot`; the NyaNinja-scoped `GITHUB_TOKEN` cannot clone that private repository. Do not paste this token into chat or commit it.
