# Branch reconciliation — 2026-12-24

Inspected `main` `f13d9ac3ba5d5c20a18bc201347ecd6dc903d2a4` after #582 merged. Remote heads: 117. Open PRs after cleanup: #583. Draft PRs: 0. #579 and #581 were closed as superseded by #582.

The machine-readable register is [branch-reconciliation-2026-12-24.json](branch-reconciliation-2026-12-24.json). Restore an archived head with `git fetch origin <full-sha>`.

## Current dispositions

- **MERGED:** #582 landed workspace identity, digest-bound browser evidence and nested HTML entrypoints on `main`.
- **DUPLICATE:** #579 and #581 were closed after #582 landed. Their unique heads still need archive tags before deletion.
- **MERGED / SUPERSEDED / ARCHIVE:** remaining heads are either already on `main`, replaced by later main implementations, or paused P3 trees preserved by archive tags.
- **UNKNOWN:** none.

Remote branch deletion is prepared, not executed. `main` and `development` stay. `development` is an ancestor of `main` and can be fast-forwarded after approval.
