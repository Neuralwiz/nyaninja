# Branch reconciliation — 2026-12-24

Inspected `main` `f0ad2c8ccd30645589c58195a012bb7f67222013`. Production `/health` reports the same tag. Remote heads: 117. Open PRs: #579, #581, #582. Draft PRs: 0.

The machine-readable register is [branch-reconciliation-2026-12-24.json](branch-reconciliation-2026-12-24.json). Restore an archived head with `git fetch origin <full-sha>`.

## Current dispositions

- **INTEGRATE:** #582 recovers workspace identity, digest-bound browser evidence and nested HTML entrypoints.
- **DUPLICATE:** #579 and #581 target the same P0 gaps. #579 fails syntax; #581 breaks preview-token and fixture contracts. Close them only after #582 lands.
- **MERGED / SUPERSEDED / ARCHIVE:** remaining heads are either already on `main`, replaced by later main implementations, or paused P3 trees preserved by archive tags.
- **UNKNOWN:** none.

Remote branch deletion is prepared, not executed. `main` and `development` stay. `development` is an ancestor of `main` and can be fast-forwarded after approval.
