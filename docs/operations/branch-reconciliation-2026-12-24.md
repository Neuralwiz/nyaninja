# Branch reconciliation — 2026-12-24

The machine-readable register is [branch-reconciliation-2026-12-24.json](branch-reconciliation-2026-12-24.json). The inspection inventory in that file is dated evidence from `main` `f13d9ac3ba5d5c20a18bc201347ecd6dc903d2a4`. The closeout block records what was executed afterwards. Restore an archived head with `git fetch origin <full-sha>`.

## Closeout

Inspected again at 2026-12-24 18:05 Europe/Stockholm.

- `main` and `development` are both `54ec430cf75df2457427486c6687f4eb517ac639`.
- Remote heads at closeout: `main`, `development`. No other pull request was open.
- #582 merged the digest-bound browser evidence, nested HTML entrypoints and Studio identity fence.
- #583 merged the reconciliation register and the recovered browser action-loop regression.
- #579 and #581 were closed as superseded by #582. Their unique heads are tagged `archive/2026-12-24/8309efa82786` and `archive/2026-12-24/a863f5af7218`.
- The four missing archive tags from this pass are on the remote. Every SUPERSEDED, ARCHIVE and DUPLICATE head in the inspection inventory has an archive tag.
- 115 prepared remote branches were deleted after a head-SHA recheck. `cursor/repo-reconciliation-fb04` was deleted after #583 merged and its head `7a8aa2fbb752dda9a1483269272fb4ef5fd60226` was an ancestor of `main`.
- Exact-SHA CI on `54ec430c`: `verify` and web-agent Chromium succeeded on both `main` and `development`.

## Production

`https://nyaninja.cryptchat.chat/health` still reports tag `f0ad2c8ccd30645589c58195a012bb7f67222013`. That is not the current `main` SHA.

The Workers Build for `f13d9ac3` failed at 2026-12-24 17:58 Europe/Stockholm. On that same SHA, the `main` web-agent Chromium proof was cancelled when `54ec430c` became the new `main` head. `54ec430c` changed only the reconciliation docs and `test/computer-intelligence-core.test.mjs`, and no Workers Build check appeared for it. `main` contains production build-path changes since the live tag, including `src/runner/*` and `demo/studio/studio.js`.

Current `main` CI is green. This closeout did not queue a Worker build or deploy. Production remains on `f0ad2c8c` until the existing Worker trigger builds the current `main` SHA and `/health` reports that tag.

## Inspection dispositions

The original inventory classified 117 remote heads: MERGED 55, SUPERSEDED 38, ARCHIVE 19, INTEGRATE 1, DUPLICATE 2, ACTIVE 2, UNKNOWN 0. Unique unintegrated trees stay recoverable from archive tags. Do not merge an archived tree onto current `main`.
