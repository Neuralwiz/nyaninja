# Algorithm evolution v1

Status: implemented on the candidate branch and merged with current `development`. Production deploy, live Cloudflare Mission and paid-model autonomy remain `not_run` until exact-head checks and the release path complete.  
Inspected baseline: `development` `be5bd033177359085655b8bd9a5dbc65159b5476`  
Date: 2026-12-26 (Europe/Stockholm)

NyaNinja keeps one Operator, one Mission scheduler, one RunJournal, the existing capability packages, Project Memory, Skill Engine, Laboratory isolation and independent verification. This slice adds algorithm contracts and a Genome Vault projection. It does not add a second scheduler, journal, memory store or agent loop.

## Source inspection

| System | Implementation | Production caller | Gap |
|---|---|---|---|
| Cognitive Skill Engine | `src/reality/cognitive-skill-engine.mjs` | runtime, factory, agent-loop, chat acquisition | Skills remain reference-only |
| Capability evolution helpers | `src/core/capability-evolution.mjs` | previously test-only | Now called by algorithm comparison |
| Capability packages and discovery | `capability-package.mjs`, `capability-acquisition.mjs`, `capability-requirement.mjs` | chat `capability_acquire` and restart rehydrate | Algorithm packages reuse this admission path |
| Linux Laboratory | execution agent, isolated candidate worlds, Repair Sandbox | chat and laboratory bindings | Algorithm experiment uses isolated worlds and the Mission scheduler |
| Mission scheduler | `mission-task-scheduler.mjs`, `mission-task-graph.mjs` | runtime and commander | No separate hypothesis DAG exists; causal hypotheses remain a set |
| Independent verification | candidate contract, Repair Sandbox, skill verifier | chat and runtime factory | Plant benchmark uses a separate evaluator identity |
| Project Memory | `project-memory.mjs` | coordinator, factory, chat | Algorithm versions persist as typed lesson metadata |
| RunJournal | `journal.mjs` | runtime and coordinator | One journal |
| Evolution cycle | `mission-evolution-cycle.mjs`, `laboratory-evolution.mjs` | intelligence cycle when supplied | Production promotion stays forbidden |
| Causal learning | `src/reality/causal-learning.mjs` | lesson lookup | Chat does not record new causal experiments |
| Pattern Engine | `src/patterns/pattern-engine.mjs` | runtime and chat | Unchanged |
| Prediction calibration | `src/reality/prediction-calibration.mjs` | runtime, pulse, flywheel | Unchanged |

## Contracts

`src/core/algorithm-contract.mjs` binds stable identity, source digest, lineage, typed ports, preconditions, postconditions, environment, determinism, resource limits, benchmark and holdout digests, observed metrics, failure domains, compatibility, verification status and recovery path.

An algorithm cannot grant permission, change acceptance rules, admit itself or mark itself production-promoted. Optional `algorithmContractDigest` on an executable package changes package identity only when present, so historical packages keep their identities.

Genome Vault (`src/core/algorithm-genome.mjs`) is a projection over Project Memory and the capability package store. Discovery, verification, admission and promotion stay separate. Revocation removes a version from discovery.

## Experiments

Plant benchmark: `src/core/plant-algorithm-benchmark.mjs` runs the existing Blender bridge solvers. The baseline is the default `translate` plant. Candidates are the existing `two_bone` solver and a topology selector over those solvers. The evaluator recomputes reviewability and rejects self-scoring, frozen-pose wins, original mutation and holdout leakage.

Scheduling benchmark: `src/core/scheduling-replay-benchmark.mjs` replays compiled Mission plans against `selectReadyTasks`. Replay is simulated. It is not evidence of better live performance. Production scheduling is unchanged.

Admission is fail-closed. A candidate is stored as `plant_solver_select` only after independent measurement, a correctness improvement over the baseline, and membership on the Pareto front. If no candidate improves the baseline, the result is `no_improvement`.

## Reuse

A later runtime rehydrates the admitted package through the existing capability package store, rediscovers `plant_solver_select`, and executes the exact digest in Bubblewrap. The skill reference remains `reference_only`. Controlled production replacement still requires the GitHub and release process.

## Local proof

`npm run algorithm:evolution` and `node --test test/algorithm-evolution.test.mjs`.

Blender memory is `not_run` unless a separate measurement is recorded. CI without Blender still runs the contract and falsification tests; the live plant mission requires Blender.

## Operator algorithm evaluation and method reuse

`algorithm_evaluate` (`src/core/algorithm-evaluate.mjs`) runs a declared JavaScript or Python `solve(input)` through the existing repair sandbox. Each fixture runs in a confined child process that cannot read the staged fixtures: Node's permission model for JavaScript, and Landlock for Python when the kernel provides it. If Landlock is unavailable, Python uses a measured seccomp open-deny fallback after preloading the computational modules the source filter still allows. Python fails closed when neither confinement engine is proven.

- Evaluation requires two acceptance fixtures, one holdout and one negative control with distinct inputs. `properties` makes the evaluator generate unseen inputs from a recorded seed and check declared invariants: finite output, determinism, output variation, permutation invariance, translation invariance, scale equivariance, numeric bounds and monotonicity. A check on a missing output field fails. `edges` adds the generator bounds, and `reference` compares the candidate with a reference implementation on generated inputs. The candidate never sees the generated cases and cannot supply their expected answers. A method is stored only after these generated checks pass. `alternatives` are tried in order until one passes. `baseline` is evaluated on the same fixtures.
- `search` samples a bounded parameter space in one sandbox run, rejects samples that violate any declared invariant, and replays the winner. `adaptive` spends the second half of the budget refining around the best candidate and stops when refinement stalls. `tradeoffs` reports a Pareto front. `selectedDigest` binds the selected parameters to the evaluated source. `algorithm_method_reuse` accepts the same `search` after a reuse or composition passes. Visual quality stays `not_run`.
- Fixture, property and apply cases run in parallel, each in its own confined child process.
- `persistMethod` stores a passing method in project memory as `nyaninja/algorithm-method/v1` with its contract, version, dependencies, resource limits, applicability, limitations and evidence digests.
- `algorithm_method_reuse` discovers stored methods, re-verifies one on new fixtures and applies it to new inputs. Each measured reuse outcome is kept as a bounded history beside the stored method, so later missions see passed and failed reuses. Refusals and unavailable evaluators do not count against a method. Revoked, superseded, stale, tampered, incompatible and environment-mismatched methods are refused. Project memory marks the stored method itself revoked, so removing the revocation note does not restore it. Discovery and reuse report the originating Mission and run, the evaluation evidence, the lifecycle and the capability needed to reuse the method.
- `algorithm_method_reuse` action `compose` chains 2–4 stored methods of one language into a new candidate. The composition must pass its own fixtures and generated properties, and a stored composition is refused once any bound parent version is revoked, superseded or stale.
- A composition returns its final stage output; `expose` also returns named intermediate outputs.
- A method stored or re-verified in the current run can back a Blender `run_isolated_script` through `methodIdentity`. `selectedDigest` on that script binds exactly the inputs measured by a search in the same run; other inputs or an unknown digest are refused. `usedMethods` records the bound inputs.
- Construction briefs that describe algorithm, method or parameter work keep those clauses as `uncheckedMethodInstructions` instead of requiring them as physical parts.
- `mission_commit_plan` compiles capabilities from journal tool receipts, including prior-run observations. Mission activity events are not environment evidence.
- Prior-run `intelligence.pulse` receipts stay in the next Operator brief as an unanswered question. They are not proof.
- `genesis_beam_evolution` keeps the three newest passed analytical results in project memory. Physical validation stays `not_run`.

SDF feature receipts now include `surfaceAgreement`: normal deviation, local curvature on smooth fields, sharp-feature correspondence, two-way distance and topology. Coverage or a small global p95 is not treated as proof that the mesh matches the source field. During coarsening, unchanged source observations are reused only while the SDF source digest, mesh identity and `sdf-observe-v1` algorithm version still match. Missing required identity stays `unknown` and is never treated as `same`. If a mesh change cannot be bounded to a known region, candidate measurements fall back to a full recompute. The receipt then runs a full independent recompute on the chosen candidate.

Verified construction techniques use the same project-memory boundary as `nyaninja/construction-method/v1` (`src/core/construction-method-memory.mjs`). A technique is stored only from independent feature and coverage receipts, keeps no mesh or creative output, and is reusable only after two distinct verified objects. Chat construction feedback may reuse that technique on an unseen matching defect and must refuse when the environment, remaining vertex budget, thin-wall/cavity preconditions or defect class no longer match.

A connected fused assembly of spheres, capsules and circular polylines can still hit a representation ceiling: sections stay nearly circular, and silhouette information plus curvature variety stay limited. `detectPrimitiveFusionCeiling` records that defect. After two verified cases, Method Memory may select `sdf_swept_skeleton`. That path derives a spline skeleton from the brief's parts and counts, then evaluates swept generalized cross-sections as an SDF. Radius, eccentricity, profile and twist vary along each curve. A brief that asks for ribs may modulate the sampled radius along the spine; ribbed assemblies keep the sampling domain close enough for that period to survive meshing. Spread appendages start inside the parent on the local surface normal, hold a root flare derived from parent radius, shaft radius and attachment angle, then turn from that normal toward the limb tangent before tapering. The earlier center-ray flare improved some tentacles and sharpened others: glance angle and sibling spacing did not separate those limbs. The thin shafts lost the flare before the section cleared the parent, and one emergence station stayed inside the curved mantle. A spine-attached limb near the parent cap still uses the buried center start, because a local-normal flare there cut a sharp rim. A thin parent uses a shorter turn so the branch join stays continuous. `measure_appendage_roots` scores that profile from child-owned sections after the parent surface, and a pinched join or a blurred blob must not outrank a flared root. Method Memory stores that refuted glance/sibling claim, the supported local-normal mechanism, the residual crease as an open defect (showcase tentacleD junction curvature 0.2498), and the local showcase build time of 129796 ms against the 300000 ms Laboratory limit. Form hierarchy is measured by `measure_form_hierarchy`: the primary sweep must have the largest independent volume, and its smallest projected silhouette share across front, side and three-quarter views must be at least the largest secondary share. On the showcase before this change the mantle was the largest volume, but secondary volume was 1.91 times the mantle and the front silhouette was led by a tentacle. Hard-coded primary and secondary scale changes improved hierarchy on one brief and regressed measured root metrics on current main. Those scale rules are not the construction method. Blind one-at-a-time radius perturbation was also tried: primitive 0 improved volume dominance from 1.91 to 1.58, spiked tentacle A junction curvature from 0.161 to 0.274, and cost 864s across 6 Blender builds. Re-deriving attachment stations after that same parent scale recovered tentacle A junction from 0.274 to 0.155, but tentacle A flare fell from 1.777 to 1.675 and tentacle C junction rose from 0.142 to 0.181, so attachment recompute is not sufficient. Hierarchy still failed because the front view stayed secondary-led: tentacle C 0.174 and shell 0.173 against mantle 0.129. Receding tentacle C lowered its front share to 0.155, but the shell rose to 0.177 and the mantle stayed 0.132. `estimateFormHierarchy` screens volume and silhouette from the SDF primitives without meshing; Blender `measure_form_hierarchy` remains the verification measurement. On the showcase the proxy matched the primary part and the fail result, with secondary-volume-ratio delta 0.09 and primary-silhouette delta 0.04. Method Memory stores the refuted perturbation, re-derived-attachment and single-limb gesture claims. The over-smoothing form-definition guard still refuses a candidate that erases prominence, concavity, silhouette or curvature contrast.

Stored methods are reference data. They grant no permission and are not treated as generally correct. Fixture-driven chat acceptance lives in `test/algorithm-chat-acceptance.test.mjs` and `test/method-construction-chain.test.mjs`. `node scripts/run-method-construction-experiments.mjs` records three method-to-construction experiments. `node scripts/run-live-autonomous-assignment.mjs --construction` prepares a 2 USD autonomous acceptance and stays `not_run` without explicit approval. An approved run starts only when the server enforces that cap through `maxMissionCostUsd`, which only the owner's project key may set. It is `verified` only after successful `algorithm_evaluate`, `application_invoke`, `application_visual_observe` and `chat_asset_import_engine_manifest` receipts and a delivered chat asset whose SHA-256 matches that import.
