# GitHub delivery inspection

Status: active repository contract
Effective: 2026-12-31 (Europe/Stockholm)

Ordinary NyaNinja development uses this path:

`inspect → patch → test → PR against main → exact-head CI → owner-authorized merge → Cloudflare Workers Builds → live /health`

## Risk classification

`scripts/delivery-risk.mjs` classifies whether a pull request touches ordinary or high-risk surfaces. The classifier never merges, never deploys, and never enables auto-merge.

Merge stays `needs_human`. Auto-merge remains disabled unless the owner explicitly approves enabling it.

High-risk surfaces include:

- workflow, security policy, Wrangler, container, release-gate or governance-contract changes;
- any pull request whose base is not `main`;
- failed, pending, missing or SHA-mismatched checks.

`scripts/inspect-github-delivery.mjs` is a read-only inspection of repository settings and open pull requests. Missing admin rights stay blocked. The script never changes repository settings.

The automation never force-pushes, never uses `--admin`, and never disables branch protection.

## Resume after failure

A failed check leaves the same branch and pull request open. Repair the head, push a new commit, and let exact-head CI run again. Do not reuse a previous green SHA. Do not merge `development` as a substitute for `main`.

## Production

Cloudflare Workers Builds already deploys `nyaninja-repair-control` from `main` after `scripts/await-github-ci.mjs`. Live proof is `GET https://nyaninja.cryptchat.chat/health` whose `version.tag` equals the deployed commit. A merge is not a deploy, and a deploy is not a live verification.
