# Model cost control v1

## Scope

This change makes the existing Mission model-cost ledger more conservative and reduces routine chat model pricing. It does not add a second agent, scheduler, journal or provider registry.

## Routing

- Ordinary chat and bounded small-game requests use `grok-4.3` with a 4,096-token output ceiling.
- Explicitly complex engineering, architecture, repair, security, cost audits and non-trivial game work use `grok-4.7` with an 8,192-token output ceiling.
- Project names alone do not trigger the expensive model; routing follows task complexity and explicit engineering/audit intent.
- Existing local Ollama selection remains local and does not silently fall back to xAI.
- Paid research-role calls remain opt-in through `MISSION_RESEARCH_ALLOW_PAID_MODEL=true`.

Routing is deterministic and intentionally conservative: it selects a model, not an execution permission or verification result.

## Adaptive Resource Intelligence

`composeAdaptiveResourcePlan` reuses this router, the existing Mission budget and capability discovery. Greeting turns skip the Operator catalog and omit the unavailable-tool dump from the projected self-model. Explicit read-only inspection uses `grok-4.3`, a short inspect prompt and the `source-inspect-allowlist.mjs` deny list. Substantial Mission turns keep the capable model unless remaining budget is tight, and they receive the full authorized catalog. Ranking may reorder that catalog; it does not hide authorized tools. Full-scope history is capped at 160,000 characters so the serialized request can stay under long-context pricing on a USD 1 Mission ceiling. Before every paid call, the loop windows older tool output and named-file evidence in the outbound request only; the durable journal, latest batch, owner instructions and tool-call IDs stay intact. Before a paid call, the loop also fits a request whose message-plus-tool footprint would cross that long-context bound: it compact older tool output and uses the compact self-model. If a reservation still cannot fit while budget remains, one smaller retry may shrink further. Recovery compares the whole request footprint, including tools. If remaining grant or Mission budget is tight, the plan prefers the economy model and a smaller output ceiling. Budget recovery may shrink output, compact context or continue in a later stage. It never raises the owner ceiling, never hides authorized tools, and never treats a tool receipt as verification.

Blocked runs still report accrued `runCostUsd` so a delegated grant can record spend that already happened.

A bounded question that only asks for the live `GET /health` `version.tag` is answered from Worker `CF_VERSION_METADATA`. That path journals `observe_worker_health`, spends no model budget and does not open a cost reservation. Repair, source inspection and unrelated status questions still use the normal model and tool path.

Live delegated measurement on `b2d6ce49` after this path shipped: Hello used `grok-4.3`, 1,870 input tokens and `$0.002686`. A bounded inspect used `grok-4.3` and `$0.023409`, then stopped after `github_inspect_public_source` returned `GITHUB_RATE_LIMITED` for path `health`. A later diagnosis that asked for a minimal patch left the inspect scope because the word `patch` was treated as repair intent, loaded the full catalog, and still failed to recover a source read. Read-only diagnosis that only proposes a patch now stays on the inspect catalog.

## Mission spend ceiling

New Mission cost records default to **USD 2.00**. `MISSION_MODEL_COST_BUDGET_USD` remains the deployment override. Existing Durable Object records keep their persisted ceilings; the new default applies to newly created Mission records. A deployment override continues to control the default for new records.

`maxMissionCostUsd` on `/api/chat` lowers that Mission's durable ceiling before the run starts. The cap persists, and later owner continuation cannot raise it.

The owner may explicitly authorize up to **USD 5.00** for one new Mission through Studio (`authorizeMissionCostUsd` on `/api/chat`). The server enforces that hard maximum. Authorization is bound to the exact `projectId` and `missionId`, recorded with actor and time, and allowed only before any reservation or spend. It is idempotent for the same amount and cannot top up later. A previously lowered cap cannot be raised this way. Delegated grants, continuation capabilities, owner continuation payloads and missing owner credentials are rejected. The default remains USD 2.00 when the owner does not authorize more. Studio maps an authorization failure to a specific Swedish message instead of the generic start-failure text.

Owner continuation may still migrate a legacy ceiling up to the configured default, but never above an owner-authorized ceiling or a lowered cap, and never by resetting spend. Supervisor continuation keeps the existing ceiling and its own per-wakeup limit. Studio shows the authorized ceiling together with booked spend, reserved amount, uncertain conservative charges and remaining budget.

## Preflight reservation

Before every xAI Responses request, the adapter reserves the larger of:
- the minimum reservation floor (USD 0.01); and
- a conservative request estimate derived from serialized text/tool input, a separate per-image token allowance (so base64 screenshot bytes are not miscounted as text tokens), the model's published input/output prices, the configured maximum output tokens, long-context pricing and a 25% margin.

The reservation is made before network I/O. If the Mission has insufficient remaining budget, the provider is not contacted. A remaining model budget of zero also stops the Operator before `model.complete`, including answer repair, so a zero-model budget cannot reach the gateway. Production Worker model construction also requires the durable Mission budget adapter; if that adapter is unavailable, paid xAI model construction fails closed rather than silently running unmetered. Provider-reported usage wins at settlement; token-derived usage is next; if usage is absent, the full reservation is charged conservatively. An outcome that cannot be established remains reserved and is charged conservatively on expiry. Explicit late provider evidence may replace that conservative expiry once, including an upward correction. A late estimate cannot refund an expired reservation. Adapters treat an already-expired conservative settlement as complete when no later provider figure is available, so a finished long call is not discarded. Provider `cost_in_usd_ticks` is accepted as a digit string as well as a number.

This is a preflight exposure bound based on the maintained price table, not a guarantee against a provider changing prices or billing rules without notice. Actual provider cost is reconciled and any overrun remains visible.
## Retry and request de-duplication

- Only provider errors explicitly marked safe to retry (notably an HTTP 429 rejection) are automatically retried.
- Network failures, timeouts, upstream 5xx responses and incomplete streams are treated as ambiguous because the provider may already have accepted or billed the request. They are not automatically replayed.
- Paid xAI timeout retries default to zero; local Ollama retains one timeout recovery attempt for non-trivial work.
- The reasoning-effort compatibility retry only runs when the provider identifies that exact parameter as unsupported. Generic 400/policy failures are not resent.
- Explicit 429 rejections release their reservation using reported usage or a zero-cost rejection estimate. Documented policy-violation responses reconcile at the USD 0.05 fee when no provider usage is supplied.
- Identical web_search and x_search queries share an in-flight/success result within a Mission run. Ambiguous failures stay cached for that run; only a safe 429 can be replayed.
- Model and search requests use a stable per-run prompt_cache_key and the matching `x-grok-conv-id` header; xAI reports exact per-request costs including cached input and server-side tool usage.
- Durable conversation history stays append-only. Volatile mission intelligence, plan state, self-model and tool map are sent only on the latest request and are not stored back into history. Ordinary calls send a compact self-model: decision-local tool names, no unavailable-tool dump, and no architecture graph unless the owner asked about system structure. The authorized tool schemas remain on the request.
- Tool schemas keep the first ranked order for the run. A newly discovered tool is appended instead of reshuffling schemas already sent. Current ranking after new observations is sent in a compact `CURRENT DECISION VIEW` so the model can change priority without breaking the cache-stable schema prefix.
- A verified Laboratory step proves that sub-goal. If a mandatory plan step remains open, the Operator continues within budget. `VERIFIED_WORK_COMPLETE` is used only when every remaining open step is marked `optional: true`. Title wording alone does not make a step optional.
- Replay telemetry may include `cachedShare`, `prefixSharedChars` and `prefixStableShare`. Prompt text stays out of replay.
- `scripts/measure-mission-model-cost.mjs` reconstructs a comparable Operator mission offline and reports per-call bytes, prefix stability and estimated cost. It makes no paid provider calls. Production-size comparison uses the Studio repair mission with the real tool catalog. xAI documents cache matching from the start of the input messages; `instructions` is the start only when that field is set. This adapter sends the system prompt inside `input` and does not set `instructions`.

## Paid search tools

search_web and x_search previously called the xAI Responses API directly without using the Mission model-cost ledger. They now reserve and settle through the same durable Mission budget as chat. Search requests set max_turns (3 for web search, 2 for X search), retain provider usage telemetry, and reconcile X Search's per-post/profile fees when only token estimates are available. X Search remains on xAI by design.

## Image generation

Grok Imagine generation/editing now reserves against the **same Mission-wide cost ceiling** as chat and paid search before provider I/O. The project still retains its separate durable asset-category allowance (default USD 5 per project) as a cumulative cross-Mission cap; it is a subordinate category limit, not a second Mission spend authority. Both reservations must succeed before the provider is contacted, and a category-cap refusal releases the Mission reservation. Generation reserves USD 0.08 (the maximum 2K/medium output rate); editing reserves USD 0.09 (2K/medium output plus the USD 0.01 input-image fee). These bounds follow xAI's published pricing and should be reviewed when the provider price table changes. Provider-reported usage wins at settlement; an ambiguous outcome is charged at the full reservation on conservative expiry. A budget denial or local preflight failure does not consume one of the run's image-generation slots or the provider-failure allowance.

## Capability policy

No general tool catalogue, browser capability, research role or Mission execution budget is removed. The controls prevent duplicate paid requests, account for actual spend, and de-duplicate identical work; they do not restrict the agent's ability to navigate, inspect, research, delegate or repair when the task requires it.

## Explicit non-goals / remaining work

- Budget recovery keeps up to 4,000 characters of the latest tool batch and compact older tool output more aggressively, so a smaller retry still has the evidence needed to continue. A later recovery step may keep 2,500 / 600 characters when the first compact still cannot reserve.
- A cost-ceiling pause reports that the next model step did not fit the remaining budget. `preview.internal` and other private preview hosts are not counted as public web sources.
- Before `continue_open_plan` spends another model call, the Operator compares remaining budget with the run's measured average settled cost per call plus one reserved verification/finalization call. If that remainder cannot cover both, the run stops blocked with `OPEN_PLAN_BUDGET_RESERVED` and names the open steps. A repeated final answer with the same open plan and no new tool evidence ends incomplete (`OPEN_PLAN_INCOMPLETE`) instead of buying another identical-context call. After independent verification has passed, leftover steps marked `optional: true` do not buy another call (`VERIFIED_WORK_COMPLETE`). If a mandatory plan step is still open, the Operator continues that remaining work within budget instead of treating the verified sub-goal as whole-mission completion. These outcomes run the existing answer policy on the model text without another paid call, and they keep the trusted pause or incomplete note. Independent verification stays `not_run` unless a verifier receipt passed.
- This is a per-Mission ceiling, not a global daily or account-wide xAI spend cap.
- The xAI Management API integration remains read-only; it does not change account spending limits.
- Gemini/Groq adapters are not enabled by this change. Public-data routing to another provider requires a separately reviewed provider adapter, current data-retention/training policy review, secret handling and quality benchmarks.
- A live paid-provider test is not part of CI. Unit tests use mocked provider responses.

After an eligible pre-dispatch denial, Operator compares the resized request
including tool schemas using the adapter's input bound. The per-call tool map
tracks the focused catalog. A smaller request still requires a new successful
reservation under both ceilings. A final denied reservation with a positive
remainder can seed a resource question in the zero-model-call intelligence pulse.
