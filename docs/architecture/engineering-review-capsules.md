# Engineering review capsules

## Purpose

Turn model-generated workspace edits into something an owner can inspect before any write. This is a review boundary on top of the existing workspace editor, not another agent, executor, journal or file store.

## Current implementation

`workspace_apply_edits` already owns all workspace writes. It validates every path against the project write policy, reads each file through the bounded read API, verifies the expected SHA-256, applies strict unified diffs or exact replacements, and commits the entire batch through one Durable Object compare-and-swap transaction. A failed file rejects the entire batch.

A `dry_run: true` call now returns a `nyaninja/workspace-review-capsule/v1` object containing:

- the current workspace revision;
- each candidate path and operation;
- old and proposed SHA-256 values;
- line additions/removals;
- bounded before/after source excerpts;
- a SHA-256 digest over the complete review projection.

The capsule contains no write capability. Its digest identifies the review payload; it is not an approval token and cannot authorize a write. Dry-run preparation checks that the workspace revision did not change while the review was being assembled. The existing apply path re-reads current files and re-checks hashes inside the atomic write transaction.

The tool's model-facing contract explicitly says to show the capsule, wait for owner approval, and apply only the files the owner selected. The actual write still goes through the existing write-risk policy and `workspace_apply_edits`; there is no second apply path.

## Intended review interaction

1. NyaNinja reads the pinned project state and produces one or more bounded candidate edits.
2. It calls `workspace_apply_edits` with `dry_run: true`.
3. The chat renders the returned capsule as a review card with a file list, before/after excerpts, copy actions and per-file selection.
4. The owner selects the files to keep and explicitly approves the write.
5. NyaNinja sends only those selected edits back through `workspace_apply_edits`, preserving the exact old hashes from the review.
6. The owner receives the resulting revision and per-file hash receipts.
7. NyaNinja runs the required build/tests and a separate verifier. A patch being applied is not a successful repair.

The current change provides the bounded, digest-bound review data contract, stale-revision protection and an interactive Studio chat card. The card renders each file's bounded before/after excerpt, allows per-file selection, copies review excerpts, and sends an explicit owner-approval instruction only after the proposal run has finished. The approval message carries the selected paths and old/new hash contract. NyaNinja must recreate the selected patch, dry-run it and compare the resulting hashes exactly before writing; if a hash or revision differs, it must stop and prepare a fresh review. The card does not copy full source files or apply patches directly from the browser.

## Safety and cost rules

- A review capsule is not a commit, approval, permit or evidence of correctness.
- Never apply a candidate merely because its dry run validated.
- Never silently include unselected files in the apply request.
- If any expected hash changes, discard the stale review and regenerate it from the new workspace revision.
- Keep source excerpts bounded; never send full workspace contents back as review metadata.
- Do not trigger a build just to display a diff. Build only after an approved patch is actually applied, and reuse the exact resulting workspace revision.
- Keep `unknown`, `not_run`, rejected and failed distinct from verified pass.
- Do not allow this review feature to write NyaNinja's own protected runtime, policy, workflow, evaluator or test files through the ordinary project-workspace path.

## Acceptance checks

- Dry run produces a deterministic capsule digest for the same revision and patch.
- Dry run never mutates files or advances the workspace revision.
- Stale workspace revision during review returns a rejection and no write.
- If the coordinator cannot provide a revision pin, dry-run review fails closed.
- Any stale per-file SHA rejects the whole later apply batch.
- Capsule contains bounded before/after excerpts and exact old/new hashes.
- A successful apply returns the authoritative new workspace revision and hashes.
- Browser tests verify that the chat review UI renders the capsule, allows per-file selection/copy, and requires explicit approval before applying.