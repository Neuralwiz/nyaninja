# Predictive Capability Intelligence v1

Status: implemented as a deterministic preflight over existing Mission Intelligence, recovery classification, Research Frontier and the intelligence cycle. Not a second agent runtime.

## Purpose

Detect likely capability blockers before additional paid model calls, choose the cheapest meaningful diagnostic, and refuse to repeat a known failure without new evidence.

The live production Mission `intel-live-3c2c0c1e3d82` spent 9 model calls and `0.842545` USD after `github_inspect_public_source` failed with `GITHUB_RATE_LIMITED`. A later `github_connection_check` failed with `GITHUB_CONNECTION_NOT_FOUND`. The missing private connection did not explain the public-read stall, and repeating either call could not create a new authorized identity.

## Runtime path

- Own-codebase and repository inspection now run `github_diagnose_source` as the first read, before the first model call, when that tool is available.
- `predictCapabilityBlockers` reads journal receipts and cheap connection state. It is advisory only.
- Mission Intelligence includes the predicted next action and cheapest diagnostic.
- `github_connection_check` reports `missing` instead of throwing, so a missing private connection is a diagnostic rather than a public-read failure.
- Mission Replay exposes the diagnose capsule so an external agent can bind a later claim such as `GITHUB_RATE_LIMITED` to the receipt instead of model prose.
- After `GITHUB_RATE_LIMITED`, recovery uses an authorized project installation identity when one is connected. Rate limits, grants and owner authorization are never bypassed.
- `product_source_checkout` may resolve the public commit through that same authorized identity after an unauthenticated rate limit.

## Pulse

After experience consolidation, `runMissionIntelligencePulse` can wake the next observation-mode intelligence cycle from verified failures. The pulse is idempotent, journal-checkpointed, model-free and review-only. It does not relaunch interactive chat, spend the owner model budget, or promote a candidate.

## Trust boundary

- Predictions are not receipts of future tool results.
- A missing GitHub connection still blocks private reads.
- Unauthenticated public reads remain subject to GitHub rate limits.
- Production promotion, GitHub writeback and verifier changes remain owner-gated.
