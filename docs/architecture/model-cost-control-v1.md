# Model cost control v1

## Scope

This change makes the existing Mission model-cost ledger more conservative and reduces routine chat model pricing. It does not add a second agent, scheduler, journal or provider registry.

## Routing

- Ordinary chat and bounded small-game requests use `grok-4.3`.
- Explicitly complex engineering, architecture, repair, security, autonomous-agent and non-trivial game work use `grok-4.7`.
- Existing local Ollama selection remains local and does not silently fall back to xAI.
- Paid research-role calls remain opt-in through `MISSION_RESEARCH_ALLOW_PAID_MODEL=true`.

Routing is deterministic and intentionally conservative: it selects a model, not an execution permission or verification result.

## Mission spend ceiling

New Mission cost records default to **USD 1.00**. `MISSION_MODEL_COST_BUDGET_USD` remains the deployment override. Existing Durable Object records keep their persisted ceilings; the new default applies to newly created Mission records. A deployment override continues to control the default for new records.

## Preflight reservation

Before every xAI Responses request, the adapter reserves the larger of:
- the existing minimum reservation (USD 0.15); and
- a conservative request estimate derived from the UTF-8 byte length of serialized input/tool definitions, the model's published input/output prices, the configured maximum output tokens, long-context pricing and a 25% margin.

The reservation is made before network I/O. If the Mission has insufficient remaining budget, the provider is not contacted. Production Worker model construction also requires the durable Mission budget adapter; if that adapter is unavailable, paid xAI model construction fails closed rather than silently running unmetered. Provider-reported usage wins at settlement; token-derived usage is next; if usage is absent, the full reservation is charged conservatively. An outcome that cannot be established remains reserved and is charged conservatively on expiry.

This is a preflight exposure bound based on the maintained price table, not a guarantee against a provider changing prices or billing rules without notice. Actual provider cost is reconciled and any overrun remains visible.

## Explicit non-goals / remaining work

- This is a per-Mission ceiling, not a global daily or account-wide xAI spend cap.
- The xAI Management API integration remains read-only; it does not change account spending limits.
- Gemini/Groq adapters are not enabled by this change. Public-data routing to another provider requires a separately reviewed provider adapter, current data-retention/training policy review, secret handling and quality benchmarks.
- A live paid-provider test is not part of CI. Unit tests use mocked provider responses.
