# GitHub delivery automation

Status: active repository contract
Effective: 2026-12-28 (Europe/Stockholm)
Inspected `main`: `bdbc65bf60745ea1b33cafe03bd80f114e2ef977`

Ordinary NyaNinja development uses this path:

`inspect → patch → test → PR against main → exact-head CI → auto-merge → Cloudflare Workers Builds → live /health`

## Risk limits

`scripts/delivery-risk.mjs` is the merge classifier.

Auto-merge is allowed only when all of these are true:

- the pull request targets `main`;
- it is not a draft;
- the head SHA is the SHA that received the required checks;
- the changed files, including both sides of a rename, are ordinary under the risk classifier;
- required checks for those files passed on the exact head;
- the pull request base and risk classification are unchanged immediately before merge.

These stay `needs_human`:

- workflow, security policy, Wrangler, container, release-gate or governance-contract changes;
- any pull request whose base is not `main`;
- failed, pending, missing or SHA-mismatched checks.

The automation never force-pushes, never uses `--admin`, and never disables branch protection.

## Current GitHub settings observed 2026-12-28

Read-only inspection of `Neuralwiz/nyaninja` after `main` moved to `bdbc65bf`:

- default branch: `main`
- `allow_auto_merge`: true
- `main` protected: true
- required status checks visible on the branch: `fast`, `verify`
- repository rulesets: none visible
- Cloud Agent `gh` token: no admin; `GET /branches/main/protection` returns 403, so review, force-push and deletion settings stay unread
- this pull request remains high-risk because it changes delivery workflows and governance contracts

GitHub-native auto-merge can be armed for ordinary pull requests. High-risk pull requests, including changes to the delivery workflow, stay `needs_human`. The `delivery-automerge` workflow still refuses force-push and admin bypass.

## Resume after failure

A failed check leaves the same branch and pull request open. Repair the head, push a new commit, and let exact-head CI run again. Do not reuse a previous green SHA. Do not merge `development` as a substitute for `main`.

## Production

Cloudflare Workers Builds already deploys `nyaninja-repair-control` from `main` after `scripts/await-github-ci.mjs`. Live proof is `GET https://nyaninja.cryptchat.chat/health` whose `version.tag` equals the deployed commit. A merge is not a deploy, and a deploy is not a live verification.
