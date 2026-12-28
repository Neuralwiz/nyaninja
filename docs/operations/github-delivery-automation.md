# GitHub delivery automation

Status: active repository contract  
Effective: 2026-12-28 (Europe/Stockholm)  
Inspected `main`: `816dcebee7fb63cb7d74f80ff65bd7debb5ffbf5`

Ordinary NyaNinja development uses this path:

`inspect → patch → test → PR against main → exact-head CI → auto-merge → Cloudflare Workers Builds → live /health`

## Risk limits

`scripts/delivery-risk.mjs` is the merge classifier.

Auto-merge is allowed only when all of these are true:

- the pull request targets `main`;
- it is not a draft;
- the head SHA is the SHA that received the required checks;
- the changed files are ordinary under the risk classifier;
- required checks for those files passed.

These stay `needs_human`:

- workflow, security policy, Wrangler, container, release-gate or governance-contract changes;
- any pull request whose base is not `main`;
- failed, pending, missing or SHA-mismatched checks.

The automation never force-pushes, never uses `--admin`, and never disables branch protection.

## Current GitHub settings observed 2026-12-28

Read-only inspection of `Neuralwiz/nyaninja`:

- default branch: `main`
- `allow_auto_merge`: false
- `main` branch protection: off
- repository rulesets: none
- Cloud Agent `gh` token: no admin, cannot change protection or auto-merge settings

Until an owner enables `allow_auto_merge` and protects `main` with the required `NyaNinja CI / verify` check, GitHub auto-merge cannot be armed. The `delivery-automerge` workflow can still merge an ordinary pull request after exact-head checks, without bypassing protection. High-risk pull requests, including changes to that workflow, are not auto-merged.

Owner settings that complete the intended GitHub-native path:

1. Enable repository auto-merge.
2. Protect `main`: require a pull request, require `NyaNinja CI / verify` (and other classified checks), forbid force-push and deletion.
3. Leave admin bypass unused.

## Resume after failure

A failed check leaves the same branch and pull request open. Repair the head, push a new commit, and let exact-head CI run again. Do not reuse a previous green SHA. Do not merge `development` as a substitute for `main`.

## Production

Cloudflare Workers Builds already deploys `nyaninja-repair-control` from `main` after `scripts/await-github-ci.mjs`. Live proof is `GET https://nyaninja.cryptchat.chat/health` whose `version.tag` equals the deployed commit. A merge is not a deploy, and a deploy is not a live verification.
