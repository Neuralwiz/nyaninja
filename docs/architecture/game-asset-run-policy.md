# Game asset run policy

The project-scoped durable USD budget is the primary spend boundary for generated and edited assets. A separate per-live-run ceiling limits asset-operation churn before a playable build.

## One shared operation budget

The budget counts both `game_asset_generate` and `game_asset_edit`. It is not an image-count budget: an edit consumes an operation just like a generation call. The default ceiling is 12 operations per live run, with a separate maximum of 6 failed provider attempts.

The Worker may receive two optional operator-owned variables:

- `GAME_ASSET_MAX_OPERATIONS_PER_RUN`: integer from 1 to 12.
- `GAME_ASSET_MAX_FAILED_OPERATIONS_PER_RUN`: integer from 1 to 6.

These values can tighten the compiled ceilings but cannot raise them. Model output, project files and tool arguments cannot change this policy. Missing values use the defaults. Malformed values disable paid asset tools for that run while leaving ordinary chat and other capabilities available.

The budget tool now exposes `assetOperationsLeftThisRun` and `assetOperationsPerRunLimit`. The older `imagesLeftThisRun` and `imagesPerRunLimit` fields remain as compatibility aliases; they represent the same shared generate/edit operation count and should not be used by new clients.

The Worker also accepts two operator-owned reservation variables:

- `GAME_ASSET_GENERATION_RESERVATION_USD`: defaults to USD 0.08.
- `GAME_ASSET_EDIT_RESERVATION_USD`: defaults to USD 0.09.

These are conservative preflight reservations, not fixed provider prices. Operators may raise either value up to USD 2.00 per operation, but cannot lower the safe defaults. Values must be finite decimal USD amounts with at most four fractional digits. Missing values use the defaults; malformed, too-low or above-ceiling values invalidate the optional asset policy and suppress paid asset tools for that run. Provider-reported usage is reconciled after each successful call; if usage is absent, the full reservation is charged conservatively.

Automatic provider quality selection (`auto`) is intentionally not exposed while reservations are based on explicit low/medium tiers. It can return when the provider supplies a trustworthy preflight quote or a verified maximum-cost contract.

Per-call USD reservations and the durable project-wide budget remain separate controls. A per-run operation slot is returned when preflight, budget reservation or a provider request fails before an asset is returned. Only an attempted provider request increments the failed-attempt counter; a failed preflight or rejected budget reservation does not. Once the provider returns an asset, its operation slot remains consumed even if a later R2 persistence step fails. An ambiguous transport/timeout, server-error or malformed-success response retains its operation slot and is never automatically repeated; only a definite provider rejection releases the slot (while still counting the failed attempt).
