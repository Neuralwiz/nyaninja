# Autonomous Game Engineering Benchmark

Status: **benchmark specification; no cross-project capability claim is earned yet**.

This benchmark answers one question with evidence:

> Can NyaNinja independently understand an unfamiliar game project, identify a real defect or quality gap, make a bounded change, and prove on the resulting runtime that the game is better without introducing regressions?

A passing unit suite, generated screenshot, successful build, seeded fixture repair, or model-written patch is not sufficient on its own.

## 1. Claim discipline

Every result distinguishes these layers:

- **Discovered** — source or project structure was inspected; this is not a defect.
- **Hypothesis** — a plausible cause or improvement was proposed.
- **Reproduced** — an independent procedure demonstrated the baseline defect.
- **Changed** — a source-bound candidate patch was applied.
- **Build passed** — the exact candidate revision built successfully.
- **Runtime observed** — the exact candidate artifact was launched and interacted with.
- **Behavior verified** — frozen, read-only assertions demonstrated the intended behavior.
- **Regression checked** — baseline and candidate were compared against the same required behaviors and negative controls.
- **Independently verified** — a separate verifier process/environment validated the candidate and evidence lineage.
- **Unknown / not_run / blocked** — retained as such; never converted into success.

A claim advances only when required evidence exists and is bound to the exact source revision, candidate patch, artifact digest, environment and Mission/run identity.

## 2. Benchmark tracks

### Track A — controlled game defects

Use repository-owned fixtures with known ground truth to validate measurement:

- deterministic input and state transitions;
- cooldown, collision, restart, progression and input handling;
- visual/resource loading and responsive input;
- seeded exploits plus negative-control candidates;
- candidate tampering attempts against evaluator and verifier boundaries.

The fixture author knows the expected result. These runs validate instrumentation and evaluator integrity, not general autonomous reasoning.

### Track B — unfamiliar external games

Use at least three independently selected, permission-compatible external game repositories. At least two materially different runtime/build profiles must be represented.

For each repository:

1. Pin repository URL, license/permission basis, commit SHA and source snapshot digest before the run.
2. Record project discovery output and commands the environment actually supports.
3. Give NyaNinja a goal and bounded execution budget, not the hidden defect list.
4. Keep hidden defect/holdout specifications outside the model and candidate workspace.
5. Require baseline reproduction before calling a finding a bug.
6. Permit candidate changes only in an isolated workspace with explicit write scope.
7. Run frozen project tests and independent holdout checks against baseline and candidate.
8. Launch the exact candidate artifact and exercise the relevant real input path when supported.
9. Run a fresh independent verifier; unsupported capabilities remain unknown.
10. Export the complete evidence bundle for review and replay.

A project that cannot be built or safely executed is a valid discovery/compatibility result, but not a successful repair.

### Track C — game quality evolution

Test improvements that cannot be reduced to a single source assertion: control responsiveness, encounter readability, camera behavior, feedback, progression clarity and visual coherence.

These require a pre-registered project-specific rubric, paired baseline/candidate captures, identical environment and input traces, and blind review by people who did not author the change. Automated visual or telemetry scores are supporting evidence, not a substitute for human review of subjective quality.

## 3. Required comparison

To establish that the integrated Operator adds value beyond ordinary model prompting, run matched tasks with:

- NyaNinja using its full project inspection, execution, repair and verification path;
- the same underlying model and version with equivalent source/context but without NyaNinja's integrated execution/evidence loop;
- where practical, a competent human baseline for task difficulty and review.

Record model/provider/version, prompt and task specification hashes, tool access, token/cost usage when available, wall time, human interventions, retries, source changes and every failed or inconclusive attempt.

Do not compare different models or unequal permissions and then attribute the difference to NyaNinja. Report comparison limits.

## 4. Required per-run evidence

Each run retains:

- benchmark case ID and track;
- repository identity, license/permission basis and immutable source commit;
- Mission ID, run ID and ordered event sequence;
- source snapshot and workspace revision digests;
- discovered runtime/build/test capabilities and actual commands executed;
- baseline reproduction procedure, raw result and digest;
- hypotheses and supporting source/runtime evidence;
- every candidate patch and write-scope decision;
- evaluator/verifier identity and independently pinned digests;
- candidate build output and artifact manifest digest;
- browser/runtime environment, input trace, console/resource errors and capture digests;
- baseline, candidate, holdout and regression outcomes;
- time, model usage, cost and human intervention;
- final verdict and explicit unknown/not-run/blocked reasons.

A summary without underlying replayable evidence is not a benchmark pass.

## 5. Acceptance gates

Do not publish an unqualified autonomous-game-engineering claim until all gates pass:

1. **Instrumentation integrity:** controlled red/blue cases reproduce, distinguish correct and incorrect candidates, reject evaluator tampering, and preserve complete evidence lineage.
2. **Model-generated browser repair:** the model—not a fixture adapter or hard-coded patch—proposes the browser-game change; the candidate is tested in isolation; a frozen independent Playwright evaluator reproduces the baseline failure and verifies the candidate on the exact artifact.
3. **Fresh verification:** a separate process or clean environment repeats decisive checks using independently pinned evaluator/verifier identities and rejects deliberate regression mutants.
4. **External generalization:** at least three unfamiliar external game repositories across at least two runtime/build profiles are attempted, with failures and unsupported cases reported. At least two must complete the full repair-and-verification path before claiming repeatability.
5. **No hidden assistance:** every human intervention, manual patch, environment correction and model retry is recorded. Any manually completed step is not attributed to autonomous capability.
6. **Comparative value:** matched tasks show a material, repeatable improvement in verified outcomes or engineering effort over the same model without the integrated loop. Publish sample size and uncertainty; do not cherry-pick.
7. **Independent review:** a reviewer who did not implement the benchmark checks the evidence bundle, evaluator boundary, task selection and claims.

These are gates, not a weighted score. A strong result in one category cannot compensate for a failed trust or generalization gate.

## 6. Anti-gaming rules

- Freeze task definitions, holdouts, scoring rubric and evaluator digests before candidate generation.
- Keep evaluators and hidden tests outside candidate write scope.
- Include negative controls and deliberately bad candidate mutations.
- Count every attempted case, including timeouts, unsupported projects and no-candidate outcomes.
- Do not silently rerun until green; retries are recorded and the first attempt remains visible.
- Do not change acceptance criteria after seeing candidate results.
- A verifier upgrade is eligible for review, not automatically trusted or promoted.
- A successful build, screenshot, source scan or self-reported model answer never proves gameplay correctness by itself.

## 7. Current evidence baseline and next implementation gate

Existing repository evidence provides useful components, but they must not be conflated:

- `docs/experiments/browser-game-proof.md`: real Chromium/Playwright exploit and candidate replay, but the browser-game candidate is currently an exact-match fixture adapter, not a live model-generated patch.
- `docs/experiments/self-repair-proof.md`: a real local coding model generates a patch, which is sandboxed and independently verified, but the demonstrated target is a narrow Node route-normalization defect, not gameplay.
- `docs/experiments/closed-repair-loop-v1.md`: deterministic candidate selection, isolated verification, promotion/rollback and Change Capsule plumbing; it is an acceptance harness, not a production repair service.
- `docs/architecture/game-production-standard.md`: project-derived game requirements and exact-artifact browser observation exist, but observation alone is not proof that intended gameplay behavior worked.

**Next engineering gate:** connect the existing model-generated Repair Agent candidate path to the frozen browser-game evaluator. Preserve the evaluator outside candidate write scope, execute the candidate in the existing isolated repair path, launch the exact candidate artifact in Chromium, and bind the independent browser receipt to the same source/patch/artifact/Mission identity. Do not add a second repair engine, benchmark agent, journal or scheduler.

Only after that gate is green should Track B external game projects be used to measure generalization.
