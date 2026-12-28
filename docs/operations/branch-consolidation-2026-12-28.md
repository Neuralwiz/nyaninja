# Branch consolidation — 2026-12-28

Inspected `main` `816dcebee7fb63cb7d74f80ff65bd7debb5ffbf5` at 2026-12-28 (Europe/Stockholm). `main` is the integration branch. `development` remains retained and is not a promotion path.

## Recovered onto the current delivery branch

| Source | Head | Disposition |
|---|---|---|
| #761 `cursor/recover-tool-ordering-proof-55b4` | `5b49d288f42d7dcb08362407af69658f850f525a` | Unique skill-proof binding was absent from `main`. Cherry-picked. |
| #748 `cursor/repair-resume-acceptance-1985` | `85cd2440aef42f4926ff0c8a46418b47490d606f` | Unique repair-resume acceptance was absent from `main`. Cherry-picked. |
| #725 `fix/algorithm-reuse-evidence-dedup-20261226` | `8ceb85862a15188bcee5effb7c50ad1b0cd672a1` | Unique reuse-evidence dedup targeted stale `development`. Cherry-picked onto this `main`-based branch. |

## Not merged

| Source | Head | Disposition |
|---|---|---|
| #759 `cursor/geometry-anatomy-integrity-3bb2` | `f5a4ae8be040a0ae84290a7b2ef6ea2d582c8334` | Conflicts with later geometry work on `main` (#758, #764, #765). The older catalog-style structure parser would regress the current requirement-derived path. Keep the head recoverable; do not merge. |
| #760 `cursor/sync-development-main-32a6` | `16da4bb26c8c7c88dafbd9b266d8e23d37f42218` | Targets `development` and restates a large stale tree. Unique proof work is recovered through #761. |
| #762 `cursor/consolidate-ordering-proof-e140` | `e6532ed196998d853742900e0b71eccb36a651fb` | Same stale `development` consolidation as #760. |

Restore any retained head with `git fetch origin <full-sha>`.
