# Asset production inside NyaNinja

Asset production is a capability of the active NyaNinja project and Mission, not a separately mounted application.

## One authoritative runtime

- The active chat Mission supplies the project identity, workspace, policy context, receipts and cancellation boundary.
- The existing project coordinator owns the asset inventory and metadata. Binary objects remain in the project's private `GAME_ASSETS` R2 namespace.
- The same Mission-scoped tool registry exposes listing, budget inspection, generation, editing, batch generation, raster processing, procedural sprites, animation sequence compilation, validation and asset-pack publishing.
- The project's Art Bible lives at `assets/art-bible.json` in the same workspace. It is read and updated with the workspace's normal compare-and-swap and Mission run fence.
- Generation spend is reserved by the durable project budget. Hashes, immutable asset records and CAS remain authoritative.
- Build hydration and project asset audit consume the same project inventory. Browser Run evidence is the final proof that exact registered asset hashes and animation frames were actually loaded and rendered.

## Supported workflow

1. Inspect the active project's workspace, asset inventory, Art Bible and remaining budget.
2. Call `game_asset_plan` with the owner brief. It derives the real roles this game needs, unique silhouettes, exact reuse matches and the next `game_asset_generate_set` batch. Planned, reused, generated, bound, loaded and used stay separate. Leftover art from another game stays unmatched.
3. Derive art direction and stable game-object bindings from the actual game requirements.
4. Generate or edit assets, or use deterministic procedural sprites when that style is appropriate.
5. Inspect exact hashes with `game_asset_inspect`. Repair matte, bleed, framing or contrast with `game_asset_process` before any paid regeneration. If pixels are clean, check runtime scale, pivot, camera and scene contrast. Then compile animation sequences from exact stored frame records.
6. Update the game's source to reference the returned asset/sequence descriptors.
7. Build and Browser Run the project, then inspect the asset audit. Stored or generated does not mean integrated or verified.

All of these operations use the existing chat Mission and project services. There is no separate asset database, registry, queue, provider client, project identity or Mission.

## Retired standalone prototype

The former `demo/studio/asset-studio/` FORGE shell generated its own project ID, project key and Mission ID in browser storage. That was a second project lifecycle and is not the product architecture. Its standalone route is retired (HTTP 410); its static prototype is retained in the repository temporarily for reference only. Do not reconnect it or create a new asset subdomain.

The next UI work belongs inside the main NyaNinja chat/workspace and must consume the already active project and Mission. It must not mint credentials or identities in the browser.

## Chat-native 3D models

A stored candidate GLB is previewed by `chat_asset_render_preview` on the existing Linux Blender computer. That path first observes the running container, including Worker revision, container instance, toolchain and Blender availability. A successful Worker deployment does not prove that an already running container has updated. Compatible older containers may still render when the required executables are present; missing Blender or the preview script is a capability blocker. The preview hydrates the exact stored revision, renders a bounded PNG, and captures the manifest and PNG bytes during that same computer execution before workspace export. Publication uses the existing project asset store. `chat_asset_render_evidence` only verifies already published views. Artifact production, publication, visual quality and independent verification stay separate. Preview publication is not visual-quality proof. A prior preview failure is scoped to the candidate hash, execution implementation and environment; an unchanged deterministic failure is not retried automatically, and a material implementation change permits one bounded new attempt.

Construction feedback, tool ranking and the Operator loop use the existing Capability Graph analyzer on these product operations. Evidence is not selected or executed until a published raster identity exists for the current candidate. Missing raster inputs resolve to an available producer such as preview or raster import. The graph remains descriptive: it does not authorize writes, raise budgets or replace Mission scheduling.

Each model decision receives a compact operational prompt and a ranked working set of authorized tools. A capability omitted from that working set remains registered and can be restored for the next decision with `capability_acquire`. Authoritative receipts, inventory and hashes stay outside the model context.

A standalone model request stays on the Operator. `chat_asset_produce` no longer creates or revises geometry; create/modify return `GENERAL_CONSTRUCTION_PREFERRED` and the Operator uses the existing Blender construction path. `chat_asset_bind` writes an exact stored hash into the open game. `src/core/chat-asset-intent.mjs` remains a classifier for tests and destination words; it no longer skips the agent loop. Use-intent follows the stored model and the owner's destination words; it does not depend on a hardcoded game title. A finished model turn is not scored as an unverified game. `src/core/chat-asset-doctor.mjs` inspects exported GLB bytes for topology, normals, UVs, materials, bone weights, frozen animation, mesh deformation and export compatibility. A passing model is stored through the existing project asset inventory. Missing UVs and factory non-manifold warnings stay warnings; injected structural defects fail closed.

The chat shows a small WebGL view of those exact GLB bytes: orbit, zoom, and clip playback. A later message such as "Gör honom dubbelt så stor och ge honom fyra armar" stores a new asset id and keeps the previous version. That focused revision still uses the project's stored model after an unrelated Mission in the same project. "Använd den i Askvakt" or "Använd den i Eldkrona" binds that exact stored hash into the open project when the original mission goal, `index.html` title, or workspace path names that project as a whole token. File contents are not treated as project identity, and a substring such as "Ask" does not match Askvakt. The inventory binding is updated, `assets/bound-models.json` keeps every previously bound model and records the new hash, `bound-model.js` fetches those bytes, checks SHA-256, and adds parsed mesh nodes to a live scene graph when one is observable, and `index.html` loads the binder. The use-request itself is not treated as proof that Askvakt is open. A workspace needs `index.html` plus a canvas, `game.js`/`main.js`, or an existing binder. A named project that does not match the open workspace is refused. A later bind does not drop earlier models. Binding is not gameplay proof: a hash check or gameplay snapshot id is not scene use, and the receipt stays `gameplay: not_run` until a later build and Browser Run observe mesh nodes with that asset id and digest in the live scene. Bound GLB clip `extras.events` drive the in-game hitbox, collision damage, and NyaKit SFX/VFX consumption; Godot import drops those extras, so the Godot gameplay runtime reads the same events from the GLB bytes.

This slice builds humanoid, skeleton, wraith and tentacle-horror recipes. A final boss without a named body is an armored humanoid, not the tentacle fixture. Wings and other unsupported anatomy are reported and omitted. The model is not claimed as drawn or used in combat merely because it is bound.

## Offline Blender acceptance

Run `npm run blender:zero-credit` with Blender available. Set `NYANINJA_BLENDER_ARTIFACT_DIR` to choose a dedicated output directory. The fixture reimports the GLB in a separate workspace, checks its rig and Idle action, and verifies the delivered master, GLB and renders against their original hashes. The receipt covers local packaging only. Ordinary chat, visual quality and autonomous construction remain untested.

Blender inspection renders restore the authored camera and presentation before `save_blend`. Exported GLB bytes are persisted as hash-checked text chunks beside the `.blend` persist path so a missing binary can be restored only for the same export path. Stored project GLBs receive Asset DNA from the GLB digest and a construction-source record; this does not invent a procedural creature graph. Independent Khronos validation stays `not_run` when no validator is bound. Studio delivery still uses `chat_asset_import_engine_manifest` and the existing project asset store.

`application_discover` returns the extracted construction requirements, structural parts and constraints, selected geometry algorithms, native feasibility, candidate methods, missing Blender prerequisites and a `blenderOperationCatalog` with every allowlisted `op`, argument hints, `blender_geom_lib` primitives and a compact valid `application_invoke` example. Ordinary Studio construction turns keep `application_discover`, `application_invoke`, `application_observe` and `application_visual_observe` in the Operator working set. `application_invoke` items must use `{op, args}` from that catalog, including general `add_loft` surfaces. Unknown or invalid Blender operations fail closed with recoverable diagnostics listing the valid names; that validation error is not a reason to abandon Blender. `application_invoke` executes Operator-authored `operations[]` or `run_isolated_script` code. `useDiscoveredComposition: true` returns optional editable planning metadata from the requirement-derived compiler and does not replace authored geometry. The compiler remains a planning helper, not an automatic tree, gantry or lantern builder. The Worker writes both `blender-bridge.py` and `blender_geom_lib.py` into the application workspace so production Blender and the Worker stay on the same operator set. When a brief requires joined parts, ground contact, hanging supports or other measurable physical relations, asset-graph compilation is not treated as a finished method if Blender can measure those relations. A constructed workspace GLB is stored with `chat_asset_import_engine_manifest` before preview. Incomplete mandatory construction, unverified structural requirements or a blocked render stay incomplete; they are not reported as finished. Candidate verification imports the stored GLB into an isolated Blender process and does not overwrite a saved construction `.blend`. Ground contact is measured per disconnected mesh island from evaluated vertices. Whole-object lowest Z and vertex clamping are telemetry, not attachment or grounding proof. A stored candidate with unchecked structural measurements stays incomplete. Render evidence counts only when it is bound to the current candidate hash, scene digest, scene content digest, workspace revision, render configuration and artifact hash. The content digest ignores the blend file path, so the first save of an unchanged export stays current. A later geometry change makes that render stale. A stored GLB is not mission completion. Organic or cinematic language does not block local construction when the allowlisted operations can satisfy the structural requirements. Cinematic or neural geometry that cannot be produced stays an unmet visual limit. Fal and Voyager are not authorized for active selection. DNA sidecars are re-derived from stored GLB bytes and keep a bounded motion summary.

Production readiness requires technical validity and independently assessed visual quality in addition to requirement and animation checks. Independent improvement requires comparable measured views, matching scene and image evidence for both versions, a change from failed to passed, and no increase in measured defect count. Defect-count reduction is telemetry only and stays `needs_human` while visual quality is `not_run`. Visual pass requires an independent assessor bound to the rendered artifact SHA-256.

Requirement-derived construction compiles named parts into fused organic masses, branching curves, remeshed continuous surfaces, subdivision, displacement, smooth shading and Principled PBR values. The primitive cube baseline remains available only as a measurement fixture. Structural scores and visual scores stay separate. A valid GLB export is not visual quality and is never reported as AAA. Run `npm run blender:organic-acceptance` for the deterministic before/after Blender measurement.

### Blender revision evidence

A resumed operation compares its final scene with the native scene opened before that batch. The observation includes separate digests for source mesh geometry, UVs, materials, rig, animation curves, object placement and presentation. The comparison is scoped to the batch. A reset has no baseline. Missing hashes and external or dirty image data prevent preservation of the corresponding domain. The bridge reads embedded image data without opening external texture paths. This is a change detector for the fields inspected, not a certificate of rendered equivalence or complete support for every Blender feature. A later scene change invalidates earlier visual feedback.

After the offline fixture, run `blender -b "$NYANINJA_BLENDER_ARTIFACT_DIR/scene.blend" --python-exit-code 1 -P scripts/check-blender-domains.py` with the output directory set. The test reopens the original master between probes and never saves edits.

### Motion observations

Use `application_invoke` with `sample_motion` to sample an armature over an inclusive frame range. The summary is in `motionSamples`. Use the same probe parameters on `application_visual_observe` for the active action. Specify the support mesh and the intended points explicitly.

```json
{"op":"sample_motion","args":{"armature":"Rig","frameStart":1,"frameEnd":120,"groundObject":"Support","contactPoints":[{"bone":"pad","endpoint":"tail"}]}}
```

Sampling restores the original frame and subframe. Up to 24 samples cover the endpoints, distributed frames, selected action keys and nearby motion. Check `coverage.dense` before assuming every frame was visited. Sparse sampling can miss brief events. Acceleration uses Blender units per second squared at the scene frame rate.

Each of up to 16 head/tail probes casts vertically within ±0.03 Blender units against the specified evaluated mesh. Use upward-facing ground normals. Ground contacts count probe hits. Without explicit support evidence the result is `not_run`. Sliding counts adjacent-frame hits on the same probe moving faster than 0.36 Blender units per second relative to the rigid support. Rolling and deforming supports need separate interpretation. The thresholds are heuristics. Neither mesh collision, physical stability nor aesthetic quality is certified. Bounding box overlap is no longer reported as penetration.

Run `blender -b --factory-startup --python-exit-code 1 -P scripts/check-blender-motion.py` for the motion regressions.

### Reversible plant trials

Use only when the intended contact is stationary relative to a rigid support. A deliberate slide, swing or jump is not a plant. On `application_visual_observe`, pass a named armature, a ground mesh, a single endpoint and an inclusive two-to-24-frame interval in the active action.

```json
{"armature":"Rig","groundObject":"Support","contactPoints":[{"bone":"pad","endpoint":"tail"}],"plantWindow":{"frameStart":8,"frameEnd":16},"views":["front","side"]}
```

For `application_invoke`, use the same probe parameters with `sample_motion`, top-level operation arguments `frameStart`, `frameEnd`, and `plantTrial: true`. The usual batch save policy still applies. The trial action is always discarded. The experiment binds the endpoint to its initial position in support space and tests local translation keys on a temporary action. Connected or constrained controls, locked translation, drivers, NLA tracks and deforming support meshes are outside this first implementation. Incomplete contact, missing evidence and unsupported cases do not authorize a repair.

Inspect `plantTrial.before`, `after`, `regressions` and `reviewable`. Reduced drift alone is insufficient. The comparison screens for frozen endpoints across the rig, displacement of other joints in the window and pose changes one frame outside either end when available. It cannot certify subframe continuity, twist, dynamics, surface deformation, or visual quality. No candidate is promoted. The visual observation uses current Blender samples instead of mixing in an unrelated GLB from an earlier export.

Run `blender -b --factory-startup --python-exit-code 1 -P scripts/check-blender-plant.py` and then `node scripts/check-blender-plant.mjs` after the offline delivery fixture with the same artifact directory. The latter uses a temporary copy and checks that a lower-drift but frozen result is rejected through the observation, hypothesis and feedback paths.

### Support discovery and rotation-only trials

On `application_visual_observe`, set `discoverContacts: true`, `armature` and `groundObject`. Without explicit contact points Blender scans terminal bone tails. Each candidate requires at least three consecutive contact samples without a relative step above the sliding threshold. Contact loss and fast motion split intervals. Discovery samples every integer frame, up to 120 frames and 16 probes, returning the first 32 candidate intervals and total count. For longer actions use `sample_motion` with explicit `frameStart` and `frameEnd` in overlapping chunks. A candidate can be intentional sliding. Confirm plant intent against the brief before testing any correction.

For a confirmed stationary endpoint use a separate visual observation with the same rig and rigid support. Example request for the test rig

```json
{"armature":"Crawler","groundObject":"Deck","contactPoints":[{"bone":"B","endpoint":"tail"}],"plantWindow":{"solver":"two_bone","frameStart":1,"frameEnd":12},"views":["front"]}
```

With `sample_motion` pass `solver: "two_bone"` next to `plantTrial: true`. The two-bone solver rotates a contiguous parent and child in armature space, using the source bend plane. It does not translate the chain base. The legacy translation experiment remains the default. The rotation experiment requires a reachable, non-singular target, unit segment scale and supported unconstrained rotations. It rejects locked or IK-limited controls. It records segment length error, extra angular step, target error and changes to other joint endpoints. The 15-degree added step threshold is a conservative heuristic for a sampled frame, not a physical limit. Adjacent action frames are guarded where available. Reviewable only means the disposable experiment cleared these checks. Twist, subframe behavior, deformation and runtime appearance still require review.

Run `blender -b --factory-startup --python-exit-code 1 -P scripts/check-blender-ik.py` and `node scripts/check-blender-ik.mjs` to exercise the solver and the complete local tool path. Both tests operate on temporary data.
