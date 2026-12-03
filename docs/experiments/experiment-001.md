# Experiment 001 — The Evolving World

Status: **working deterministic end-to-end reference loop; volatile storage and toy world only**.

## Purpose

This is the first acceptance loop for NyaNinja. It must do more than select a candidate: reproduce a failure, reduce it, generate harder attacks from observed gaps, compare candidate fixes against the same frozen checks, bind the evidence, promote a verified candidate, and execute a rollback verification.

## Run

```sh
npm run experiment:001
npm run experiment:001 -- --seed=42
```

## Actual loop

1. Create a seeded world snapshot.
2. Reproduce the legacy repeated-ignition exploit.
3. Delta-debug the action sequence; claim `one_minimal` only after single-action removal checks.
4. Evaluate named rapid and cooldown re-ignition attacks against four candidate configurations.
5. Scan actual candidate failures and evolve new attacks from those gaps for up to three rounds.
6. Re-run the expanded suite against every candidate.
7. Require the candidate to block the original exploit and evolved attacks, preserve the fixed combat holdout, and replay deterministically.
8. Build a digest-bound candidate revision, promote it using compare-and-swap, verify the active revision, roll back to the baseline, and verify the restored baseline.
9. Create a replay-confirmed Exploit Capsule for the minimized cooldown re-ignition attack, binding the source commit/digest when supplied.
10. Record the Exploit Capsule, baseline, minimized counterexample, candidate traces, adversarial traces, candidate digest and promotion/rollback receipts through the shared Evidence Ledger.

## Exploit Capsule

The experiment emits `nyaninja/exploit-capsule/v1` for the evolved cooldown re-ignition attack that defeats the edge-triggered candidate. The capsule records the exact seed and one-minimal action sequence, target candidate, observed invariant violation, state/trace digests, two identical replay digests, and optional source commit/source-file SHA-256. Its own SHA-256 covers the complete canonical envelope. Tampering invalidates verification. It is evidence only; it does not authorize code changes or promotion.

This capsule still describes the deterministic toy arena, not a real browser/game runtime. It is the immutable counterexample contract to carry into a future project-level repair adapter.

## The adversarial finding

The original edge-triggered fix blocks repeated ignition while fire is already active. It still permits a delayed re-ignition after the fire expires. The Sovereign-inspired generator → score → gap → evolve cycle discovers and reproduces this second-order exploit.

The stronger `single-use` candidate marks the oil source consumed after its first successful ignition. It is eligible only if it also passes the fixed combat holdout and deterministic replay checks.

## What was adapted from Sovereign

The implementation adapts engineering patterns from `Neuralwiz/sovereign`:
- named adversary catalogues instead of unstructured random attacks;
- closed rounds of generation, evaluation, gap detection and attack evolution;
- parent lineage on evolved attacks;
- stable baseline/holdout controls;
- separate shadow candidate evaluation from protected baseline state;
- explicit promotion and rollback discipline.

Chess-specific mouse DNA, anti-cheat scoring, player fingerprinting and external-site automation were not copied. The reusable idea is the measured adversarial feedback loop.

## Promotion boundary

The promotion cycle currently uses `volatile_memory_reference_adapter`. It genuinely executes compare-and-swap promotion, verifies the candidate digest, rolls back to the baseline, and verifies the restored digest inside the testable reference adapter. It does **not** persist a source-code revision, modify a real project checkout, deploy a build, or survive process restart.

Therefore this is an end-to-end reference loop for a deterministic world configuration—not yet a production coding-agent loop.

## Model limitations

- One-dimensional discrete arena; no continuous collision detection or rigid-body physics.
- No real game engine, browser, network or external clock.
- The holdout is frozen in code but not independently owned or executed in a separate trust boundary.
- The revision store is volatile; no Cloudflare Durable Object or SQLite adapter is connected.
- No OS/process sandbox or repository write tool is connected.
- Evidence signatures and journal storage still depend on caller-provided keys and the current journal adapter.

## Next acceptance gates

1. Replace the volatile revision adapter with durable, atomic revision storage and restart recovery.
2. Execute candidate code only in an isolated sandbox with filesystem, process, network, CPU, memory and secret boundaries.
3. Put the holdout evaluator outside candidate write scope and verify its digest independently.
4. Connect the same observe → diagnose → patch → verify → rollback contract to one small real NyaNinja-owned code repair.
5. Only then generalize the runner to web apps, games and other project domains.

## Adversarial repair proof

The regression suite now includes a focused vertical-slice test:

```sh
node --test test/game-adversarial-evolution.test.mjs
npm test
```

It exercises the seeded Red attack, immutable Exploit Capsule, frozen repair evaluator, a source-only Blue patch, the positive-control ignition, and denial of writes to the frozen regression test. Its injected executor is deliberately test-only: it executes a known deterministic fixture and is not evidence that hostile model output is sandboxed.

For a model-generated proof on a Linux machine with Bubblewrap and a running Ollama server, use the existing scripts in this order:

```sh
npm run repair:adversarial-proof
npm run repair:adversarial-verify
npm run repair:adversarial-promote-rollback
```

- `repair:adversarial-proof` captures the current Git commit and source digest, asks the configured Ollama model for a repair, and writes a candidate proof artifact.
- `repair:adversarial-verify` reconstructs the exact patch and re-runs the attack plus frozen project tests in a fresh Bubblewrap sandbox. It requires the network, workspace-write and host-filesystem probes to pass.
- `repair:adversarial-promote-rollback` requires a clean checkout and the independent verification receipt. It exercises a temporary local Git ref with compare-and-swap, then restores the original local HEAD. It does not push or change remote `main`.

These model-driven commands are not run by ordinary CI because they require a local model and Linux sandbox runtime. A green unit-test run is not a substitute for their candidate, independent-verification or promotion/rollback receipts.

### Production-executor integration and repeatability gate

The ordinary CI suite now installs Bubblewrap and requires
`test/adversarial-production-loop.test.mjs` to execute on its Linux runner.
That test uses a deterministic model adapter (not a live LLM) but the actual
production `createBubblewrapRepairExecutor` through the existing
`runRepairFromExploitCapsule` path. It checks the real namespace boundary
probes, the frozen holdout, and the frozen project regression test. It then
runs the vulnerable baseline as a regression mutant and requires the same
verifier to reject it.

The repair path now wraps its executor with `stable-repeat-v1`: the same
candidate and pinned evaluator must pass two sequential, independent sandbox
executions with matching semantic receipts. Log text and elapsed-time noise are
excluded; artifact identity, holdout results, isolation probes, and frozen test
outcomes are compared. A failed run, exception, timeout, or semantic mismatch
cannot become eligible.

The bounded retry loop also hashes a normalized failure signature including
the proposed patch digest and verifier outcomes. If the same patch produces
the same failure signature again, the loop stops as `repair_loop_stalled`
instead of spending the remaining attempts repeating an unchanged failure.
A materially different patch or failure signature may continue through the
configured attempt budget.

This CI integration proves the deterministic arena repair plumbing and the
real Bubblewrap boundary on the hosted Linux runner. It does not prove live
LLM reasoning quality or browser-game repair. Those remain separate evidence
requirements; browser execution stays `not_run`.


## Bootstrapped verifier ratchet (v1)

The first verifier-ratchet primitive lives in `src/reality/verifier-ratchet.mjs`.
It evaluates a candidate verifier against a known-good corpus, the historical
exploit corpus, and one newly discovered exploit. Promotion eligibility requires:
all known-good artifacts pass, V1 is shown to miss the new exploit, V2 rejects
the new exploit, V2 retains every historical rejection, and V2 stays within
the per-run and aggregate measured execution budgets.

Runner exceptions, malformed results, and budget overruns are recorded as
inconclusive and fail closed. The emitted `VerifierUpgradeCapsule` is a
content-hashed evidence record linked to the previous capsule hash. It is
**not** a cryptographic proof that the verifier is correct, a signature from
the trusted core, or automatic authorization to replace the TCB. A separate
trusted promotion gate must review and atomically pin the verifier artifact
before it becomes active.

Run the focused tests with:

```sh
node --test test/verifier-ratchet.test.mjs
```

The Game Skeptic is now connected to the verifier ratchet through
`src/reality/game-skeptic-ratchet-bridge.mjs`. The bridge judges source- and
artifact-bound browser evidence; it does not manufacture browser measurements.
The first real Playwright target and proof runner are documented in
`docs/experiments/browser-game-proof.md`.


## Scope boundary: current adversarial proof

The `repair:adversarial-proof` workflow is an opt-in, bounded proof of the
existing deterministic `discrete-oil-arena` repair path. It exercises a real
Ollama-generated source patch, Bubblewrap candidate evaluation, a second-runner
independent re-evaluation, and temporary Git ref compare-and-swap rollback.

It does **not** execute a browser game, a production game engine, continuous
physics, or an arbitrary project. The current repository does not yet contain
a Playwright/browser game runtime adapter or a concrete browser game target.
The workflow is therefore manual-dispatch only; normal pushes must not trigger
a costly model download and inference run.

Do not describe the live-Qwen discrete-arena workflow as proof of browser-game
repair. The separate Playwright proof establishes a first browser target,
reproducible cooldown exploit, deterministic fixture patch, independent
browser replay and verifier-ratchet evidence. Live-model browser repair through
`runRepairAgent` + Bubblewrap and a fresh independent browser verifier remain
open gates; those parts remain `not_run`, not passed.
