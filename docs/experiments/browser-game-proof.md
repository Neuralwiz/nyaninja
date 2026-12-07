# Browser Game Proof 001 — Cooldown Arena

Status: **first real Playwright browser target and deterministic repair receipt; live model repair is not yet connected**.

## Purpose

This target closes the gap between the deterministic discrete arena and browser-executed game evidence. It is intentionally tiny: one Canvas, one Space-key attack, a 500 ms cooldown, and a frozen runtime contract.

## Runtime contract

The browser exposes `window.__NINJA_GAME__` with:

- `reset(seed)` — reset the deterministic logical clock and state.
- `step(input)` — apply a deterministic input and logical-time advance.
- `getState()` — return a structured clone of the current state.

The baseline intentionally writes a cooldown deadline but does not enforce it. Two Space presses at logical times 100 ms and 200 ms therefore produce two attacks inside one 500 ms cooldown window.

## Browser proof

Run:

```sh
npm install --no-save --package-lock=false playwright@1.65.2
npx playwright install chromium
npm run game:browser-proof
```

The runner launches Chromium and serves the actual target through a local HTTP server. It performs the following browser interactions on desktop and mobile viewports:

1. Red reproduces the cooldown bypass twice and requires identical replay digests.
2. Blue applies one exact-match candidate patch in memory; it does not edit the checked-in vulnerable fixture.
3. Independent Playwright replays require one attack, not two, on both viewports and across two runs per viewport.
4. An effective input-capture mutant must stop all attacks.
5. A deliberately late/ineffective negative control demonstrates the V1 verifier blind spot; V2 must reject it.
6. Source and built-page digests, replay digests, console errors and screenshot digests are recorded.
7. The runner assigns one `missionId` (`<runId>:browser-game-proof`) and carries it through the exploit capsule, change receipt, top-level proof, runtime capture, evidence packet and evidence-ledger entries. The evidence packet and ledger are checked against that exact Mission identity before the proof is written. The resulting source-bound evidence is passed through Game Skeptic and the verifier ratchet. The ratchet itself runs in a fresh Node child process; the parent enforces a wall-clock deadline and sends `SIGKILL` if it does not exit.

The workflow is `.github/workflows/browser-game-proof.yml`. It uploads `artifacts/browser-game-proof.json` and screenshots even on failure when those artifacts exist. The process-isolation contract is implemented by `src/reality/game-skeptic-ratchet-process.mjs` and `scripts/game-skeptic-ratchet-child.mjs`; `test/game-skeptic-ratchet-process.test.mjs` proves both normal child completion and timeout termination with `SIGKILL`.

## Verified CI execution (2026-12-03)

- Browser workflow run: [47018858665](https://github.com/Neuralwiz/nyaninja/actions/runs/47018858665) — success.
- Repository CI run: [47018858700](https://github.com/Neuralwiz/nyaninja/actions/runs/47018858700) — success, including unit tests, real Bubblewrap integration, `exp-001 → chg-001`, closed repair acceptance, source syntax and Cloudflare Worker dry-run bundle validation.
- Browser execution used Chromium 159.0.8154.6: four Red exploit runs, four Blue candidate runs, four stable replay pairs, two negative-control runs; ratchet result `eligible_for_tcb_review`.
- Proof artifact: [nyaninja-browser-game-proof](https://github.com/Neuralwiz/nyaninja/actions/runs/47018858665/artifacts/15678545931).

## Candidate artifact input

The same frozen Playwright evaluator can now consume a complete candidate `game.js` file instead of always applying the deterministic fixture replacement. This is an evaluator input seam, not yet the live Qwen-to-browser integration.

Provide a candidate file inside the checked-out repository and its independently computed SHA-256:

```sh
NYANINJA_BROWSER_GAME_CANDIDATE_FILE=artifacts/model-candidate/game.js \
NYANINJA_BROWSER_GAME_CANDIDATE_SHA256="$(sha256sum artifacts/model-candidate/game.js | cut -d' ' -f1)" \
npm run game:browser-proof
```

The runner resolves the file, rejects paths escaping the repository, requires the supplied digest to match the exact bytes, serves those bytes to Chromium, and records the candidate origin, relative input path, input digest, served-source digest and built-page artifact digest in the proof. The candidate must satisfy the same desktop/mobile replay and negative-control checks as the fixture candidate. For this input mode the receipt explicitly records that the patch itself was not included; it does not fabricate a model identity or patch provenance.

This does **not** yet call `runRepairAgentLoop`, generate a candidate with Qwen, or establish a complete same-Mission Repair-to-Browser lifecycle. That remains the next integration gate.

## Trust and claim boundaries

- This is a real Chromium/Playwright execution of a browser game target, not a screenshot mock or a direct unit-test call.
- The repair in this first proof is a deterministic exact-match fixture adapter. It is **not** a Qwen-generated patch and does not claim that `runRepairAgent` has repaired a browser game yet. The separate-process ratchet is now killable and covered by CI, but that does not make the browser repair itself model-generated.
- The Browser Run proof workflow is separate from the existing live-Qwen discrete-arena workflow.
- The proof's Change Receipt is a browser-game-specific receipt, not a claim that the standard repository Change Capsule promotion path has accepted it.
- A successful verifier ratchet is only `eligible_for_tcb_review`; it does not automatically promote a verifier.
- The checked-in game remains intentionally vulnerable so Red can reproduce the exploit on every run. The verified candidate is served as a separate in-memory artifact and its digest is recorded.

## Next integration gate

Connect this exact Browser Run evaluator to the existing `runRepairAgent` + Bubblewrap candidate path so the model proposes the exact source patch, while the frozen Playwright evaluator independently launches Chromium against the candidate artifact. Keep the evaluator, workflow and target contract outside the model's write scope. Then run the same browser replay in a fresh verifier job and bind its receipt to the candidate source/artifact hashes before creating a standard Change Capsule.
