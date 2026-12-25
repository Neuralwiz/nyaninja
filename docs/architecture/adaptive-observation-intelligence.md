# Adaptive observation intelligence

Status: implemented candidate on the observation integration branch. Not a production deployment.

This change stays inside the existing Operator, Mission, GitHub inspect tools, journal and observation working set. It does not add a second agent loop, planner, scheduler, cache store or memory database.

## What changed

- Public and private GitHub inspect tools share one in-flight read budget of 4 when the Worker registers both.
- A cache hit is not permission. Public reads reconfirm repository visibility and fail closed when the provider cannot confirm it. Private reads recheck the current grant before cached source is returned.
- Cache keys are scoped by project, visibility and account. Connection-list changes clear the in-memory private cache.
- Exact commit pins must resolve to the requested SHA. Mutable refs are resolved again and then pinned.
- Concurrent identical pinned reads coalesce. Concurrent reads of the same mutable ref share one verified snapshot, then later mutable reads resolve again. Cache hits and coalesced loads are recorded separately.
- Journal receipts compose a revision-pinned observation batch with per-file SHA-256, incomplete evidence and a stable batch digest.
- Typed observations keep GitHub source, workspace files, computer state, terminal results and browser state on distinct identity and invalidation rules. Those types are not interchangeable, and GitHub reuse still requires a complete revision-pinned batch.
- Conflicting hashes for the same repository, commit and path fail closed. Neither observation stays retained.
- Adaptive ranking uses the goal, known paths, discovered imports, related tests, missing evidence and repeated failures. It does not invent files or treat a familiar filename as an architecture role.
- After a source-read batch settles, the Operator journals the batch and injects the bounded observation feedback into the existing model context.
- Loop-native `update_plan` now passes through `authorizeTool`, so a lost Mission lease or fence cannot mutate the in-memory plan. The owner goal remains locked.

## Bounds

- At most 4 GitHub source reads run at once across the shared inspect budget.
- The in-memory source cache keeps at most 64 entries. There is no persistent cache.
- Adaptive discovery ranks at most 8 candidates and returns at most 4 next observations.
- Writes, snapshot mutations, materialization and writeback stay serial.
- Observation is not outcome verification.

## Not in this change

- PR #595 source-inspection routing and named-file pre-read remain a separate candidate.
- A 2026-12-25 live baseline of the seven P0 prompts ran against production tag `7ccd35251b21cdd89c77212bca40e34609a3880b`. Six of seven runs ended `completed_with_caveat` after GitHub rate limits; named-file and compare prompts did not obtain a complete source read. That measurement is production evidence for the previously deployed Worker. It is not evidence that this candidate is live.
- Production still serves the previously deployed Worker until a guarded release.
