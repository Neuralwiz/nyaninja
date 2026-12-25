# Working-set live Mission acceptance

Status: frozen baseline; reserved defect unresolved  
Date: 2026-12-25 (Europe/Stockholm)  
Inspected branch: `cursor/final-integration-bc8c`  
Do not merge, deploy, publish writeback or run a paid production Mission without explicit owner authorization.

This document freezes the Computer Working Set mutation baseline and the ordinary-chat acceptance contract for the first independently verified engineering Mission. It does not repair the reserved defect and does not contain an Operator solution.

## Frozen baseline

Inspected source: `src/core/computer-working-set.mjs`.

`LINUX_MUTATION_TOOLS` currently contains `terminal_exec`, `terminal_job`, `project_build`, `laboratory_wake`, `laboratory_repository`, `laboratory_verify`, `chat_asset_render_preview`, `mission_laboratory_checkout`, `mission_laboratory_construct` and `mission_laboratory_export`.

The reserved unresolved defect is `product_source_checkout` (`risk: write`). It mutates the Linux computer and remains omitted from `LINUX_MUTATION_TOOLS`. A later `computer_observe` is therefore not marked stale after that checkout.

The following related tools are also omitted:

- `product_source_save_patch` (`risk: write`)
- `laboratory_tree_inspect` (`risk: read`)
- `mission_laboratory_verify` (`risk: write`)
- `mission_laboratory_inspect` and `mission_laboratory_writeback_prepare` (`risk: read`)

`laboratory_world` is classified by action: `inspect`, `continuity` and `inspect_candidate` remain reads; `establish`, `expire_snapshot` and `materialize_candidate` invalidate Linux observations. That action split is an observation improvement and does not repair the reserved `product_source_checkout` defect.

`linuxComputerObservation` currently records `computer_observe`, `engine_runtime_probe` and `terminal_job`. A later `computer_observe` is marked stale only when a listed Linux mutation tool appears after it.

Capability profiles already distinguish read and write. Receipts already carry tool names, status and outputs. Cognitive Delta tracks file-hash evidence, not Linux observation staleness. The eventual correction should use those existing contracts to invalidate only affected observations. Expanding the hardcoded list is not the required design. This Mission must not hardcode the Operator patch.

## Mutation scopes the live Mission must distinguish

- Read-only observation
- Source mutation
- Repository replacement
- Environment mutation
- Candidate mutation
- Artifact publication
- Verifier-only mutation
- Unknown mutation scope

Not every omitted Laboratory tool mutates the same environment. A read-only inspect must preserve unrelated valid observations. A checkout or construct must invalidate the observations it actually changes.

## Ordinary-chat acceptance chain

The same Mission identity must survive the entire chain:

1. Revision-pinned observation
2. Committed Mission
3. Laboratory checkout
4. Scoped candidate construction
5. Independent revision verification
6. Interruption
7. Continuation
8. Verified export
9. Authorized writeback preparation

Writeback remains unpublished until the owner authorizes publication. Focused verification is not full repository acceptance. A reused extract or environment never reuses an acceptance verdict.

The first live engineering Mission must solve this reserved `product_source_checkout` observation-invalidating defect through ordinary chat and committed Laboratory execution.

## Out of scope until authorization

- Repairing `product_source_checkout` invalidation before this live Mission
- Precomputing or hardcoding the Operator patch
- Raising Repair Sandbox CPU or timeout limits
- Enabling verifier network access
- Reusing constructor-installed `node_modules` as independent evidence
