# Branch governance

Status: active repository contract  
Effective: 2026-12-23 (Europe/Stockholm)

NyaNinja keeps exactly two permanent branches.

## Permanent branches

| Branch | Role |
|---|---|
| `main` | Stable production branch. Only `main` is promoted to the production Worker. |
| `development` | Shared active development branch. Recovered and new work lands here first. |

Temporary branches exist only when isolation is required. Each temporary branch must record an owner, a purpose and a retirement condition. Reuse an existing active branch or pull request instead of opening a competing implementation of the same capability.

## Integration rules

1. Check open pull requests and `development` before creating a new branch.
2. Integrate recovered or new work on `development`.
3. Promote `development` to `main` only after the relevant exact-SHA checks pass.
4. Never force-push `main` or `development`, and never delete either branch.
5. Delete a temporary branch only after its unique work is integrated, semantically replaced, or archived, and no active agent, pull request or deployment depends on it.
6. Archive unique unintegrated heads with a recoverable tag and a manifest entry that records the original branch name, head SHA, disposition and restore command.
7. Bind verification to the exact commit SHA under review. A previous green run is not evidence for a later revision.
8. Runtime GitHub writeback still requires owner approval and creates a mission branch or pull request. This contract does not expand that grant.

## Verification and production

- Pushes to `main` and `development` run the repository CI workflows that already gate those surfaces.
- `scripts/await-github-ci.mjs` and `scripts/deploy.mjs` continue to accept only the latest `origin/main` SHA for production.
- Cloudflare production builds remain bound to `main`. A green `development` run is not a production deployment.
- Documentation-only changes stay excluded from the production verification queue.

## Archive and restore

Archive tags use `archive/YYYY-MM-DD/<12-char-sha>`. Restore with:

```bash
git fetch origin <full-sha>
git branch restore/<original-branch-with-slashes-replaced> <full-sha>
```

The dated archive manifest under `docs/operations/` is the inventory of dispositions. It is historical evidence, not a second source of runtime truth.
