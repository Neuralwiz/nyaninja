# Live Engineering: model reliability and recovery

## Problem observed

A durable chat Mission can successfully load its workspace and complete a first tool call, then spend several minutes waiting for a later model response. The xAI Responses adapter already receives provider lifecycle events, but it emitted `model_progress` while the Worker activity mapper listened for `agent.model_progress`. That naming mismatch hid useful provider activity from Studio. A timeout then retried the same message array up to the general model retry limit, even though a timeout is a different recovery condition from a rate limit or transient network error.

## Changes in this slice

- Normalize provider progress events at the agent boundary. Provider lifecycle events become `agent.model_progress`; text deltas become a non-content `agent.model_output_progress` signal. The UI never receives private reasoning text.
- Keep elapsed-time heartbeats out of the Mission activity journal. Transport heartbeats may keep the SSE connection alive, but the agent loop no longer emits a new `agent.model_waiting` event every 15 seconds.
- Give `MODEL_TIMEOUT` its own retry budget (`maxModelTimeoutRetries`, production chat policy 1) instead of consuming the generic transient retry count. Production chat uses a 180-second model window and a 600-second total run budget.
- On the single timeout recovery attempt, preserve the current message/tool-receipt context and explicitly treat existing durable receipts as authoritative. Never assume that no earlier tool call was accepted; never repeat an acknowledged action.
- Report the actual timeout retry limit to Studio so its counter is truthful.

## Safety and recovery invariants

- A model timeout is not a tool execution. No model-proposed tool call is executed until a complete response is received and validated.
- Completed tool actions remain governed by the existing durable idempotency store. A replay uses the stored output; an expired in-progress lease remains `unknown` and is not blindly re-executed.
- The original Mission and run ID remain authoritative during resume. This change does not create another journal, memory store, agent identity, or execution engine.
- Provider progress and waiting heartbeats are activity only. They are never promoted to build, test, browser, gameplay, or deployment evidence.
- The project memory retrieval path remains the existing per-project Mission journal and workspace manifest. An empty prior-session count is a truthful result for that retrieval window, not a reason to synthesize memory.
- If Studio receives no live SSE signal for about 12 seconds, it polls the same Mission chat journal with an activity cursor (`afterSeq` / `afterIndex` / `afterId`). Recovery is read-only GET traffic: it never starts a new model call, never re-sends the chat, and never calls resume or continue. Journal activity is paged past the 256-item window instead of dropping later steps.

## Studio experience

The Live Engineering feed should distinguish:
1. model started,
2. provider activity observed,
3. model still waiting (elapsed time),
4. timeout recovery started,
5. model response received,
6. tool execution and its receipt,
7. build, artifact, browser and gameplay verification.

The implementation uses a quiet, premium engineering timeline: one collapsed summary row shows the current meaningful action; the model lifecycle is coalesced by its streamed phase key, and expanded details show only meaningful activity receipts. Elapsed-time heartbeats are not rendered or persisted as activity. Completed work, warnings and failures remain distinct. Keep the actual game preview as the visual centre when an artifact exists. Do not turn the chat into a noisy terminal or claim that a spinner proves progress.

## Limits

Provider availability, independent review and deployment remain separate checks.
The [game Mission proof](proof-carrying-games.md) covers the Worker and Chromium
with a controlled model transport. It cannot measure free-form model quality.

## Persistent project checks

On an existing project the Operator can start with one authorized, budgeted
read through the normal dispatcher. It selects the joined project map for
repository debugging, product work and project-status questions, and the game
inspector for game continuation. The current task is the latest owner intent,
not leftover files from an earlier game or app. File versions and asset counts
are inventory, not the project status. A project-status answer is accepted
only after a successful inspection receipt for the current surface. After that
inspection, leftover game files and kit versions still cannot be reported as
the current product. A checkpoint
with tool work already recorded skips this step unless the workspace changed.
Revision drift discards stale reasoning and remaps within the remaining budgets.
The coordinator returns a scalar revision for routine replay and checkpoint
checks. Selecting the read costs no model call.

The Worker projects the current revision, failed check, baseline status and next
action from the run journal on each model call. When a failed terminal or build
receipt names a source file and line, the same projection binds that location to
the current workspace file and recommends reading it. Browser snapshot and
action receipts contribute the same way: bounded page-error text, a prediction
mismatch or a black frame stay observations for the next step. The binding is
recomputed from receipts. It is not a passing check and it does not survive a
later source write. It uses the same projection at
the finish guard and at settlement. A successful tool transport with a failing
exit cannot supply a successful plan reference. An unchanged failed check leads
to diagnosis. A source change calls for retesting. An ambiguous write requires
reconciliation. Product-source checkout is Mission-bound. A new Mission that finds a dirty leftover tree parks that tree and starts a clean checkout; it does not spend model turns re-reading the old diff. Resume continues the same Mission checkout. Observations are invalid after the checkout commit or identity changes.
The terminal adapter scopes replay for exact common test
commands to workspace revision, and scopes product-source checkout commands to
the checkout commit, identity digest and Studio workspace revision. That identity
is the tracked diff, porcelain status and untracked file contents. It does not
inventory every test file. If untracked contents cannot be measured, identity
stays unread and replay is disabled.
Saving the patch advances the Studio revision, so the same checkout check cannot
replay a pre-save result as fresh evidence. If the identity cannot
be read, replay is disabled and the recovery command still runs. A saved
`product_source_save_patch` is a source mutation. Targeted `node --test` files
and checks in `/opt/nyaninja-source` count as command evidence only when the
session cwd, sync receipt and patch digest are bound. Check history is keyed by
command and execution directory, so a narrower passing run cannot clear a failed
root check. Product-source `checkInputsDigest` may carry checkout identity for
replay; a changed patch is bound by `patchSha256` and is not treated as a changed
evaluator. After `product_source_save_patch`, the same check must run again on
the saved digest. Generic Mission or verification receipts certify a saved patch only
when they bind that patch digest. A targeted check that prints TAP `not ok` or `# fail` is a failed check even when
the recorded exit code is 0. `product_source_save_patch` persists the current
checkout diff and does not replace the source candidate that produced that diff.
A failed candidate is rolled back only when an independently measured baseline
identity matches the restored identity for the workspace being repaired. A
product-source checkout identity does not replace a `/workspace` file baseline.
Product-source receipts record checkout commit, patch digest and identity digest
after the command. Restoration evidence uses live file or checkout observations.
A historical `workspace_read_file_version` receipt is not a current-file
measurement. A missing baseline, an empty `git status`, a rewritten untracked
file, or a rollback that exits 0 while a changed file remains stays
`rollback_unverified`. A later `product_source_checkout` is replayed only
while the checkout commit and identity digest are unchanged. A dirty leftover
tree is rechecked and does not reuse the earlier clean receipt. The same Mission
keeps that dirty checkout; a new Mission parks it and starts clean.
Passing constructor tests still leave
independent verification `not_run` until a digest-bound Laboratory verifier
passes. A verified patch still cannot settle as `completed` after
`github_diagnose_source` unless a later GitHub inspect or checkout content read
recorded the source. Checkout and diagnosis stay unread source. Substantial
Studio repair also stays incomplete until the owner requirement is registered,
mapped to a committed Laboratory verify task, and journal-bound to that task's
`patchSha256`. The failed-candidate brief reads that same Laboratory receipt. Only complete, non-mutating exports count as command evidence. Changes
to recognized test and configuration files make a comparison inconclusive. This
does not certify test coverage, isolation of every possible test dependency,
artifact delivery or independent verification.

On a premature final answer, the outstanding failed or stale foreground check in
`/workspace` or `/opt/nyaninja-source` can run again through normal dispatch after
a confirmed edit. A completed retest keeps the normal terminal receipt: the
invocation is `ok` and the command result stays in `exitCode`.
The guard checks revision and recognized evaluator inputs before scheduling
it. The existing limit on finish continuations, authorization, strategy
suppression, cost and idempotency still apply. Unknown effects require
reconciliation. Revision numbers and TAP durations cannot by themselves turn
a repeated failure into a new diagnosis.

A later message that asks for a website or web app is that turn's task, even
when the same project previously held a game. The build then uses the nested
app package when the task names it or when the workspace root has no package.
Studio does not reopen the leftover root game as the preview for that turn.
Deleting the last saved game version also stops the bare working copy from
returning to the library. A browser tab-scope restore that fails starts one
fresh root tab and reports the underlying browser error.

The Worker integration test uses a deterministic Responses adapter, the real
project coordinator over in-memory storage, and a network-isolated Bubblewrap
process. Two successive assertions expose defects in separate modules. Both
edits use current file hashes. The unchanged test suite runs three times.
The final step searches for remaining uses of the corrected calculation.

## Selective review against main 3021c980

| PR and inspected head | Decision |
| --- | --- |
| #319 `3161adcc` | Keep current game inspection, engine discovery, sprite delivery and audit. Align the Mission validator with the animation counters and saved-game events already emitted. |
| #320 `db1f1fdd` | Apply revision-bound, non-mutating check evidence to the current terminal export contract. Keep existing Mission scheduling and workspace fences. |
| #322 `765a1fe1` | Keep current stream activity, context shrink on eligible reservation refusal, economy fallback and owner ceilings. Provider activity carries no test evidence. |
| #336 `aa475c01` | Filter eligibility before truncating large registries. Preserve current blocked-history scoring and private access boundaries. |
| #368 `ffcf9713` | Adapt experiment comparison in the existing game reality adapter. Require signed, scenario-matched observations. Keep current design gate, project-specific controls and asset delivery. |
