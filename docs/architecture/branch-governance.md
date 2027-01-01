# Branch governance

Status: active repository contract  
Effective: 2026-12-27 (Europe/Stockholm)

NyaNinja delivers a verified change through one short-lived work branch and one pull request against `main`.

## Permanent branches

| Branch | Role |
|---|---|
| `main` | Stable production branch. Only `main` is promoted to the production Worker. |
| `development` | Retained historical branch. It is no longer a mandatory integration step. Do not delete it. |

Temporary work branches exist for isolation. Each work branch has an owner, a purpose and a retirement condition: merge or close of its single pull request. Reuse an existing active branch or pull request instead of opening a competing implementation of the same capability.

## Single active integration lane (mandatory)

Maintain at most one active maintainer integration PR repository-wide, including drafts. This is a repository-wide limit, not one PR per capability or agent. The owner designates the active PR; initially #961. All maintainers and authorized development agents coordinate through that branch. Existing extra PRs are a consolidation backlog, not permission to start new work.

Before creating a branch or PR, enumerate open PRs and identify the active lane. If one exists, reuse it for coherent changes and queue unrelated work. If the lane is ambiguous, stop new PR creation until resolved. Consolidate existing PRs only after checking unique commits, conflicts, dependencies and security constraints; preserve recoverable heads before closing superseded PRs. Never close or delete unique work blindly.

Use small independently revertible commits, batch related changes where practical, and run targeted checks during development. A newer commit may supersede pending CI; only the final exact head may be merged after all required checks and owner authorization. Finish the current coherent delivery before opening the next lane. Emergency parallel work requires explicit owner authorization and a documented retirement plan. Runtime mission writeback remains subject to its existing approval boundary; do not bypass it or silently fold unrelated mission changes into maintainer work.

## Integration rules

1. Check open pull requests against `main` before creating a new branch.
2. Branch from current `main`. Open one pull request from that work branch to `main`.
3. Merge to `main` only after the required exact-SHA checks for the changed files pass.
4. Never force-push `main` or `development`, and never delete either branch.
5. Delete a temporary branch only after its unique work is integrated, semantically replaced, or archived, and no active agent, pull request or deployment depends on it.
6. Archive unique unintegrated heads with a recoverable tag and a manifest entry that records the original branch name, head SHA, disposition and restore command.
7. Bind verification to the exact commit SHA under review. A previous green run is not evidence for a later revision.
8. Runtime GitHub writeback still requires owner approval and creates a mission branch or pull request against the default branch. This contract does not expand that grant, and it does not authorize an unapproved merge or production deploy.
9. Existing open pull requests that still target `development` keep that base until they are retargeted or closed. New work does not open a second promotion pull request from `development` to `main`.

## Verification and production

- Pull requests against `main` run the repository CI workflows that gate the changed files.
- Pushes to `main` run the same required checks for the merged commit. `development` pushes may still run CI, but a green `development` run is not a release.
- `scripts/await-github-ci.mjs` and `scripts/deploy.mjs` continue to accept only the latest `origin/main` SHA for production.
- Cloudflare production builds remain bound to `main`.
- Documentation-only changes stay excluded from the production verification queue.
- `scripts/verification-scope.mjs` is the file-to-check classifier used by CI and `scripts/deliver-change.mjs`.

## Archive and restore

Archive tags use `archive/YYYY-MM-DD/<12-char-sha>`. Restore with:

```bash
git fetch origin <full-sha>
git branch restore/<original-branch-with-slashes-replaced> <full-sha>
```

The dated archive manifest under `docs/operations/` is the inventory of dispositions. It is historical evidence, not a second source of runtime truth.
