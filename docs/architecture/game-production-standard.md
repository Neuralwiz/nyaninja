# Game production standard

NyaNinja's chat agent receives a game-specific production standard when handling game creation or substantial game changes. The standard is deliberately a model instruction layered onto the existing Operator and project workspace; it is **not** a new engine, asset registry, game template system, or independent gameplay verifier.

## Contract

The agent derives a compact internal brief from the user's request: player fantasy, genre-defining loop, camera, controls, primary mechanic, challenge, progression, visual direction and first playable objective. It should preserve the requested genre instead of routing unrelated genres into the same arena/wave-shooter implementation.

The first delivery should be a complete playable vertical slice: start state, responsive input, primary loop, meaningful challenge, collision/rules, feedback, objective progress, success/failure and restart. Additional systems are selected only when they serve the requested genre.

Implementation quality includes coherent visual direction, readable silhouettes, camera framing, animation/state feedback, stable input and timing, responsive layout, and avoiding duplicate animation loops/listeners on restart. Existing source and assets must be inspected and preserved before edits.

## Game-first HUD and Roblox-inspired production methods

Generated games must not receive permanent keyboard/tutorial overlays, WASD cards, generic control legends, floating help panels or debug badges by default. Keep the playable world and screenshot composition unobstructed. Explain controls in chat or behind an explicitly opened pause/help surface; show only a tiny, temporary contextual hint when the player first encounters a genuinely non-obvious interaction. Add mobile touch controls only when the game needs them, anchored to safe edges and outside important play areas.

Borrow Roblox Studio's production discipline without importing its UI or block aesthetic: reusable version-pinned modules, hierarchical scene organization, coherent material families, terrain/biome composition, intentional asset reuse, and performance-aware loading. These methods complement the existing hash-pinned project asset inventory and art bible.

## Social game-world specialization

When the owner asks for a social game world, virtual clubhouse or creative multiplayer world, the game-production guidance now activates a dedicated specialization. This is a production instruction layered onto the existing Operator, owner-grounded requirement contract, project asset inventory, build path and evidence ledger; it is not a new game engine or social-network backend.

The first delivery is one compact, game-first vertical slice: a welcoming hub, a small number of meaningful activity destinations, readable landmarks, expressive but lightweight avatars, a core cooperative or creative activity, and a satisfying return/progression loop. The world and player activity remain dominant; social UI is contextual and the HUD stays compact and device-aware.

### Explicit implementation boundary

The current specialization does **not** create multiplayer infrastructure by itself. Before implementing networking, the agent must inspect the project and available Worker/Durable Object/session capabilities. It must not simulate other users, presence, shared building, chat, persistence or cross-device state and describe those simulations as multiplayer. If no real transport/session implementation exists, it should build a clearly labelled local prototype and record multiplayer as not implemented/not_run.

A real multiplayer implementation must establish server-authoritative shared state, room/session lifecycle, reconnect and duplicate-action behavior, latency tolerance, conflict resolution, rate limits and abuse handling. It must reuse the existing Mission/project/asset architecture rather than introduce a competing journal, asset registry or repair loop.

### First project-scoped world-session kernel

The first runtime slice now stores a bounded room record inside the existing per-project `RepairCoordinator` Durable Object SQLite storage. It does not create another Durable Object class, project registry or journal. The Worker exposes owner-authorized room creation, invite-capability joins, player-token state reads and actions, plus owner-session closure:

- `POST /v1/projects/{projectId}/world/rooms` creates a room and its host player.
- `POST /v1/projects/{projectId}/world/rooms/{roomId}/join` consumes the room invite capability and creates a server-assigned player identity.
- `GET /v1/projects/{projectId}/world/rooms/{roomId}/state` returns the shared state to an active player.
- `POST /v1/projects/{projectId}/world/rooms/{roomId}/actions` accepts bounded movement or an activity selection, guarded by a per-player bearer token and monotonic client sequence.
- `POST /v1/projects/{projectId}/world/rooms/{roomId}/close` closes the room when called with the host player's token.

The initial kernel is intentionally small: 12 active players maximum, a bounded 10,000 × 10,000 coordinate space, 24-hour room expiry, invite secrets and player credentials stored only as SHA-256 digests, and no free-form chat or personal profile fields. Presence is derived from recent authenticated state/action requests. Actions use per-player monotonic client sequences; an exact retry is idempotent, while reuse of the same sequence for a different action is rejected. Players can also place up to 64 shared world objects using bounded asset IDs and grid-snapped coordinates; the author may remove their own object and the room owner may remove any object. The session kernel does not prove that an asset ID exists: clients must resolve object IDs through the project-owned asset manifest and must never render arbitrary paths or URLs from room state.

**Important integration boundary:** the project owner key must never be embedded in a generated game artifact or exposed to guest clients. The current Worker API has owner-authenticated room creation and invite-authenticated joining, but the game iframe does not yet have a dedicated, narrowly scoped host bridge for these calls. Until that bridge exists, generated games must not attempt to work around the boundary by copying secrets into source, query strings, local storage or browser messages. The UI should keep online play explicitly unavailable/not_run rather than display a fake join flow.

**Important runtime boundary:** this is a durable shared-state/session primitive with HTTP polling, not yet a complete real-time multiplayer game. It does not yet provide WebSocket push, reconnect UX, moderation/block/report workflows, persistent player accounts, or a tested second-client gameplay loop. Those remain unimplemented and must stay `not_run` until integrated and proven.

Safety and privacy are product requirements, not a later moderation pass. The initial interaction design should minimize personal data, avoid public popularity mechanics and unsolicited stranger contact, provide implemented block/report paths, and prefer curated emotes or bounded messages until unrestricted communication can be safely moderated. Any moderation or age-assurance service that is not actually integrated remains not_run.

This specialization is not a legal classification. A game-first design may be a useful product direction, but no feature checklist or naming choice guarantees exemption from UK or other jurisdictional platform-safety law. Legal scope must be reviewed independently against the service as actually built and the current regulator guidance.

### Evidence required for a first slice

The owner-grounded game contract should cover spawn/entry, avatar movement, meaningful interaction, the core activity, feedback/progression, desktop and mobile usability, and (only when implemented) multiplayer session behavior and moderation controls. Each objective must be mapped to source-owned assertions and real-input browser scenarios where technically possible. A build, screenshot or local simulation alone cannot prove networked multiplayer, safe communication or legal compliance.

## Owner-grounded requirement contract

Before implementation in a persistent project, the agent registers a per-request contract through `game_register_requirements`. Each objective contains an exact excerpt from the owner's prompt, an observable intended outcome and a relative importance. The Worker validates the excerpts and hashes the contract against the original request. The model is instructed to include all explicit mechanics, interactions, content and delivery constraints, without inventing genre defaults.

The exact-artifact playtester requires every registered objective to map to a project-authored claim, a bounded real-input scenario and a read-only state assertion. An objective without a test remains visible as `not_run`, and the ledger reports requirement coverage separately from gameplay proof. The requirement contract is not itself proof and cannot certify that the model's decomposition is semantically complete.

## Verification boundary

The agent should build/test and inspect the exact current preview or built artifact when those capabilities are available. It should exercise the defining mechanic, restart and a success/failure transition with real browser input where supported. Render inspection is not gameplay proof; unavailable interaction testing must be reported as unverified.

This standard does not imply production-scale content, a real asset factory, multiplayer, durable game saves, full 3D or complete genre support. Those require implementation and independent evidence in their own right.

## Cursor-style project understanding

For a persistent game workspace, the agent has two bounded read-only navigation tools:

- `game_inspect_project` maps likely engine/framework signals, entry points, npm scripts, source-file counts, asset types and gameplay-related code signals.
- `workspace_search` performs literal text/symbol search across bounded text-file reads and returns file paths, line numbers, excerpts, hashes and versions.

The intended sequence is inspect → search relevant symbols/tests → read exact files and callers → make hash-guarded incremental edits → build/test → inspect the current artifact → exercise gameplay input where available → repair concrete failures. Search and source signatures are navigation evidence only; they do not prove a feature works. If execution or gameplay verification is unavailable, the agent must say so.


## Artifact gameplay observation

After a successful build, the chat runtime retains the exact signed artifact URL and digest for the current mission. `gameplay_probe_artifact` reloads that artifact in the persistent Browser Run, dispatches a bounded sequence of allowlisted keyboard inputs, and records before/after screenshots, canvas/DOM observations, runtime errors and the executed input trace. The action sequence is chosen from the controls discovered in source; it is not guessed by the tool. A new build invalidates the previous probe target, and the short-lived artifact capability must still be valid.

The observation status is only `observed`, `failed`, or `not_run`. `observed` means the browser executed the requested input sequence and returned bounded observations; it does not mean that movement, combat, collisions, progression, restart or a win condition worked. The agent must compare the evidence with the game contract, inspect source-backed state where available, repair concrete defects, and repeat build → probe. Full gameplay verification still requires a game-specific assertion contract and an independent evaluator.


## First-party game asset contract (SVG vertical slice)

The text workspace stores bounded UTF-8 source files; binary assets use the separate private R2 inventory described below. Standalone browser-native SVG files remain useful for lightweight vector assets, but raster generation and binary asset storage are also implemented.

A game project may keep one source-of-truth manifest at \`assets/asset-manifest.json\`:

- \`schema\`: \`nyaninja/game-asset-manifest/v1\`
- \`style\`: stable style ID, short art-direction description and 3–12 hex palette colors
- \`assets\`: stable ID, kind, role, path under \`public/assets/\`, \`format: "svg"\`, SHA-256, dimensions, optional sprite-sheet frame layout and named frame sequences

The Operator exposes the read-only \`game_validate_assets\` tool for owned durable projects. It reads the manifest and each referenced SVG from the existing project workspace, verifies the content hash and dimensions, checks frame/animation references, and rejects active content or external references in SVG. It returns \`passed\`, \`failed\` or \`not_run\`; a missing manifest is not a pass.

The manifest is project data, not a second registry. The normal project workspace remains authoritative, so writes continue to use its existing compare-and-swap hashes, version history and project revision. Assets under \`public/assets/\` are included in the ordinary project build output when the project's build system copies public files.

### Reference-led raster animation frames

The existing private R2 asset inventory can now be used as an ordered animation source without introducing a second registry:

- `game_asset_edit` can preserve its source asset and create a distinct frame asset when both `outputAssetId` and `outputPathBase` are supplied. The source hash is checked before the paid edit; the new frame is created with create-only semantics, so an existing ID/path is never silently replaced.
- `game_asset_sequence` accepts 2–64 existing PNG/JPEG/WebP asset IDs and their exact hashes in playback order. It re-reads each private R2 object, checks project metadata and SHA-256, parses image dimensions from the binary header, and requires every frame to have identical dimensions.
- The returned `nyaninja/game-asset-animation-sequence/v1` descriptor contains relative public asset URLs, frame order, dimensions, FPS, frame duration, total duration and loop behavior. The game agent must wire this descriptor into the actual game update/render loop and verify it in Browser Run.
- Sequence construction is read-only and has no provider cost. It is bounded to 64 frames and 16 MiB total source bytes. Creating frames uses the durable project-wide USD spend budget (USD 5 default, configurable with `GAME_ASSET_BUDGET_USD`) and a secondary 48-generation/edit-call ceiling per Operator run; each generation/edit reserves its configured upper bound and reconciles provider-reported usage when available.

This is a verified ordered-frame pipeline, not automatic sprite-atlas packing, motion synthesis or proof of animation quality. It reuses the existing R2 inventory and source project code; it does not add another asset registry.

The binary asset path now includes a real still-image generation provider and a bounded evidence audit. The audit checks source references, exact packaged asset paths in the signed build manifest, and resource loads observed by Browser Run. It verifies asset delivery, not artistic merit, image composition, animation timing, or gameplay quality; those remain separate checks and must not be reported as complete.


## Private binary asset storage (R2 vertical slice)

Binary media must not be encoded into the SQLite text workspace. The optional \`GAME_ASSETS\` R2 binding stores immutable bytes under a project-scoped, SHA-256-addressed object key. The existing per-project \`RepairCoordinator\` SQLite store remains authoritative for ownership, stable asset IDs, path claims, roles, versions, content types, sizes and CAS updates. The metadata index is a storage index, not a second art-direction registry.

The binary asset store accepts signature-checked PNG, JPEG, WebP, AVIF, GLB, MP3, OGG, WAV, MP4 and WOFF2 files, each up to 24 MiB, with a 512 MiB per-project indexed-byte quota. It rejects MIME spoofing, unsafe paths, path collisions, stale replacements and corrupt objects. Old content-addressed objects are retained when an asset is replaced; no destructive garbage collection is performed.

When the binding exists, the Operator exposes `game_asset_list`, `game_asset_upload` and the read-only `game_asset_sequence` descriptor builder; when `XAI_API_KEY` is configured, it also exposes paid `game_asset_generate`, `game_asset_generate_set` and `game_asset_edit` tools. These are agent tools, not public upload/list/download HTTP endpoints. The private preview-file route can serve registered files under `public/assets/` without making the bucket public. Games should reference these paths relatively (for example `assets/hero.png`) in the preview.

The set tool accepts 2–3 assets in one bounded operation. It applies one shared art-direction brief to every image, preserves per-asset role and game-object binding, and can derive a new immutable variant from an earlier asset by supplying `referenceAssetId`. This helps preserve a character's identity and visual construction across selected poses or states. It deliberately reuses the same generator/editor, project asset index, durable spend budget, CAS writes and R2 bucket; it is not a second registry or generation backend. Items are generated sequentially, and partial success is returned explicitly so completed assets are not hidden by a later failure. The tool still produces still images: the Operator must wire them into the actual game and build verified frame sequences where animation is needed.

**Deployment prerequisite:** the production Worker is currently configured with the `GAME_ASSETS` binding to `nyaninja-game-assets`; the bucket remains private. Deployments to other environments must provision their own R2 bucket and binding before binary tools become available.

**Remaining integration boundary:** generated still images are stored and hydrated into Linux builds, and the asset audit can prove source reference, build packaging and Browser Run resource loading when those observations exist. It does not rate artistic quality, guarantee a sprite sheet/animation pipeline, or prove that a rendered image is aesthetically correct.


### R2 binary assets in isolated builds

The Worker binds the private `nyaninja-game-assets` R2 bucket as `GAME_ASSETS`. Before each project terminal or structured build command, the Worker loads the project's indexed binary assets, verifies the R2 object size, project metadata and SHA-256, then passes a bounded base64 payload to the isolated Linux execution Durable Object. The execution agent writes these bytes under their validated `public/assets/` paths before running the command. Binary paths are tracked separately from text workspace sync, so PNG/WebP/GLB/audio files are never decoded as UTF-8 or written into the text journal. Stale previously hydrated binary paths are removed on the next import.

The current per-execution hydration ceiling is 8 MiB across at most 100 binary assets. A project exceeding that ceiling fails explicitly with `PROJECT_BINARY_ASSET_IMPORT_LIMIT_EXCEEDED`; assets are not silently omitted. Build output capture continues to hash and sign actual files emitted under `dist/` or `build/`, including binary files, subject to the existing artifact limits (100 files, 2 MiB per file, 8 MiB total). This connects R2 source assets to real builds, but does not itself generate artwork; the agent must still create/import actual binary source files via the registered asset tool.


### Workers Builds release gate

The production Worker (the only NyaNinja Worker) is connected to Cloudflare Workers Builds on the repository's `main` branch. The build command installs the pinned Wrangler major, runs the complete `npm test` suite, then runs `node --check` over every `.mjs` file under `src/`, `scripts/` and `test/`. Only after those commands pass does the deploy command publish with the commit SHA as the Worker version tag. Pull-request previews are disabled to keep production releases on the single mainline. This gate does not install Bubblewrap or replace the separate required production sandbox proof; it is a unit-test, syntax and deploy gate, not a claim that every live integration was exercised.


### Grok Imagine raster generation

When the Worker has both `XAI_API_KEY` and the private `GAME_ASSETS` R2 binding, the game tool registry exposes `game_asset_generate`, `game_asset_generate_set` and `game_asset_edit`. Each `game_asset_generate` call invokes xAI's `POST /v1/images/generations` with `grok-imagine-image-2.0`, requests one base64 image, validates the actual image signature and size, then stores it through the existing project asset store with a stable ID and CAS hash. `game_asset_generate_set` orchestrates two or three such individual generation/edit calls sequentially under one shared art-direction brief; it is not a provider-side batch request. Defaults are 1K and medium quality, and provider usage is reported when returned. These tools create still raster images only—not motion, sprite atlases, audio or 3D models. See the [xAI image generation guide](https://docs.grok.com/developers/model-capabilities/images/generation) for the current model parameters.


### Asset usage evidence audit

After the exact compiled artifact is opened in Browser Run, `project_build` audits each registered binary asset against three independent observations: a reference in the frozen project source, a matching path in the signed build-artifact manifest, and a matching resource URL observed by the browser. The browser probe records image/media/font resources and failed image loads. Each asset is reported as `verified`, `unreferenced`, `missing_from_build`, `browser_load_failed` or `not_observed`; the aggregate remains `inconclusive` whenever evidence is missing. A missing artifact or unobserved browser resource is never treated as success. This is delivery verification, not subjective art-quality scoring or gameplay verification.


## Adaptive game quality director

The existing Operator exposes `game_quality_director` for substantial game work. The creative contract is derived from the current game's intent and contains only the outcomes that matter for that project; it is not a fixed genre checklist or a universal quality score.

The tool accepts current observations and their evidence references, plus feasible next actions through already registered Operator tools. It ranks candidate actions using project-specific objective importance, observed impact, confidence, expected gain, dependency readiness and estimated cost. The score is a relative prioritization aid, not a pass/fail threshold. A selected action is a recommendation for the Operator to execute; the tool does not dispatch tools itself.

Evidence states are explicit: `verified`, `failed`, `not_run` and `inconclusive`. A verified observation must include at least one observed evidence reference. Browser observations, signed artifact digests, playtest claims, simulations, source hashes and asset audits remain distinct evidence kinds. Missing or inconclusive evidence is not a pass. The director does not independently authenticate a model-supplied evidence reference and does not certify visual quality, gameplay, gambling math or regulatory compliance; the Operator must use actual tool receipts and current artifact/source identities when constructing the input.

Each decision is appended to the current mission's existing event journal through the validated `mission.agent_activity` event, with activity type `gameplay.quality_decision_recorded` and a compact, schema-checked decision receipt. The event is correlated to the active mission run. This reuses the existing mission journal and does not add a second memory, agent, quality database or repair loop. The production guidance asks the Operator to execute the selected existing tool, gather fresh evidence on the resulting revision, and reassess until the project's contract is evidenced, no useful action remains, or the real task/resource budget is exhausted.

## Adaptive contracts, not genre templates

The production agent must derive the game contract, telemetry surface, test preconditions and browser input sequence from the user's brief and the inspected project. The claim ledger may preserve deterministic evidence states and server-side provenance guarantees, but its test setup must not force a genre-specific entity schema, fixed DOM selector, telemetry field set, runtime kit or universal visual pixel threshold onto an incompatible game.

Use an existing project engine, simulation and test harness when they expose trustworthy state. Otherwise add the smallest read-only observation surface that reflects the actual simulation. A test helper may arrange a reproducible precondition, but it must not simulate the claimed action or increment success counters. Probe the exact signed artifact with the controls and transitions relevant to the requested game; a missing observable signal is `not_run`, while a missing expected transition after a valid probe is `failed`.

NyaNinja's runtime kit and shared playtest helpers are optional integration paths, not mandatory architecture for every canvas or browser game. Adopt them only when compatible with the project's current engine and when they reduce, rather than increase, integration risk. Keep non-negotiable guarantees universal: exact artifact/source binding, bounded execution, truthful evidence states, no fabricated telemetry, asset integrity, and no claim of gameplay success from screenshots alone.

## Visual coherence boundary

A locked art bible and a hash-verified asset inventory help keep generated images related, but they do not establish a coherent playable scene. The current pipeline does not automatically infer world composition, place assets at correct ground/foot anchors, normalize scale across different subjects, select a camera framing, or judge whether the complete desktop/mobile composition feels intentional. Asset packaging and resource-load success must never be reported as visual polish.

The first playable delivery should therefore be a deliberately small scene with one camera/world scale, a clear player focal point, a restrained environment, one readable challenge and a compact HUD. Keep generation batches to two or three tightly related assets. Inspect the exact built artifact at desktop and phone sizes as complete compositions; correct scale, anchors, layering, palette, lighting, spacing and visual hierarchy before adding more content. If actual screenshots cannot be visually inspected, visual cohesion remains `not_run`, not passed.
