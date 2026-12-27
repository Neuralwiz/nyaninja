# External agent loop and delegated intelligence runtime

Status: delegated grants, digest-bound outcome verification, grant-ceiling recovery and Adaptive Resource Intelligence are live on production Worker `nyaninja-repair-control`.

External development agents can use the deployed NyaNinja Worker as an execution environment without receiving `XAI_API_KEY` or other Worker secrets. The same Operator, Mission, journal and verifier remain the only execution truth.

## Owner path

1. Mint a new `projectId` and `projectAccessKey` the same way Studio does. The first authorized request claims that isolated project.
2. Start work with `POST /api/chat` using `x-nyaninja-project-key`, `projectId`, `missionId` and `clientMessageId`.
3. Follow progress from the SSE stream or `GET /v1/projects/:projectId/missions/:missionId/live`.
4. Read the durable journal with `GET /v1/projects/:projectId/missions/:missionId/replay`.
5. Read workspace files, project memory and `/api/credits` with the same project key.
6. Send a later owner message on the same `missionId` to continue.

## Delegated grants

The owner can mint a short-lived grant with `POST /v1/projects/:projectId/agent-grants`. The raw token is returned once and stored only as a hash. External agents then send `x-nyaninja-agent-grant` instead of the owner project key.

- Default scopes: `chat`, `mission.read`, `credits.read`, `github.read`. `workspace.read` is optional.
- Chat tools stay inside those read scopes. Workspace writes, the isolated terminal, GitHub writeback, and project ops tools stay on the owner project key.
- Default budget is `0.25` USD, maximum `1` USD, TTL 60 seconds to 2 hours.
- Depth is 1. Nested delegation is rejected.
- Grants cannot mint other grants, approve owner permits, erase Missions, or read the owner's full xAI account credits.
- `/api/credits` with a grant returns that grant's remaining budget.
- Chat spend is reserved against the grant ceiling and recorded after the run, including spend already incurred when a later step hits the ceiling.
- Simple conversation does not load the Operator catalog. Bounded repository inspection uses a short prompt and source-read tools.
- A tight remaining grant below `0.25` USD keeps a bounded observation on a compact prompt and the grant's read-only tools so the first reservation can fit. Repair writes stay on the owner path.

Unauthenticated chat, credits and mission reads fail closed. A wrong project key or grant is denied. Commander routes that require `OPERATOR_API_TOKEN` are not an external-agent path.

## Bounds

- Delegation depth is 1. A nested `x-nyaninja-delegation-depth` or `delegationDepth` other than `1` is rejected with `DELEGATION_DEPTH_EXCEEDED`.
- Mission model spend stays on the existing durable Mission budget. A grant adds a second, smaller ceiling. A grant denial reports remaining micro-USD so the model adapter can shrink output or fall back to the economy model before any paid request. If the Mission store denies after the grant allowed the amount, the wrapper reports the tighter of the two remaining amounts. Grants cannot raise the owner Mission budget. Repair work that still has remaining budget fits the next request to that remainder instead of stopping while most of the grant is unused.
- The client in `scripts/run-external-agent-mission.mjs` refuses to start when remaining credits are below `NYANINJA_MAX_SPEND_USD`.
- Replay proves journal integrity. Snapshot `outcomeVerification` is `not_run`, `passed` or `failed` from independent digest-bound verification. A completed model turn is not a verified goal. Replay binds `goalDigest` from the Mission goal and records the last run `executionStatus`.
- Replay includes a bounded `diagnostic` capsule for `github_diagnose_source`: `publicRead`, `publicError`, `connection` and `visibility`. A blocked `COST_CEILING_EXCEEDED` model receipt may also expose `reservationReason`, `inputBytes`, `toolCount`, `requestedMicroUsd` and `remainingMicroUsd`. A successful `kind:model` item may expose sanitized per-call `telemetry` (`inputTokens`, `cachedInputTokens`, `outputTokens`, `reasoningTokens`, `costUsd`, `costSource`, `latencyMs`, `inputBytes`, `cachedShare`, `prefixSharedChars`, `prefixStableShare`, model id). Tool payloads, prompt text and recovery prose stay out of replay.
- A request that names `github_diagnose_source` or `github_inspect_public_source` stays on the inspect catalog and runs `github_diagnose_source` before the first model call. A default delegated grant of `0.25` USD is treated as a tight budget for non-repair observation, because the full Operator catalog can exhaust that ceiling before the first paid call.
- Public source listing is not a content search. `github_inspect_public_source` accepts `query` for a bounded content search over verified snapshot files.
- A URL, HTTP route, symbol or function is not opened as a file path. The inspect tool rewrites that locator to a content query. A missing file is retried once as a query. A failed, empty or contradicted read stays incomplete and cannot support a root-cause claim.
- A read-only diagnosis stays on the inspect catalog even when the owner asks for a proposed patch. Words such as `patch` or `fix` escalate to the full catalog only when the work phase is an actual repair.
- When the project has one authorized GitHub connection, public inspection uses that installation identity after confirming the repository is public.

## MCP

`POST /mcp` is a JSON-RPC adapter over the same chat, replay, credits and workspace routes. It does not start a second agent loop. Tool calls require the owner project key or a delegated grant.

External development agents can also read a signal-only Mirror packet and submit friction observations. Observations stay untrusted until cited journal receipt IDs and hashes match. A verified observation is still signal-only: it cannot grant permission, change approval rules, raise a budget or promote a candidate. Mirror packets have a hop limit of 2 and never authorize an external send.

## Client

```bash
NYANINJA_PROJECT_ID=... NYANINJA_AGENT_GRANT=... \
  node scripts/run-external-agent-mission.mjs "Inspect GET /health in Neuralwiz/nyaninja"
```

The owner project key remains available for minting grants. Neither credential is a Worker secret and neither must be committed.

Production `nyaninja.cryptchat.chat` sits behind Cloudflare Access. The clients send `redirect: 'manual'` and treat an Access login redirect or HTML body as `PRODUCTION_ACCESS_REQUIRED`. That outcome is `blocked` / `liveModelAutonomy: not_run`. A login page is not a chat receipt, credit balance or verification result.

Machine-to-machine callers also send Cloudflare Access service authentication when `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` are present. The current NyaNinja Access application allows only the owner One-Time PIN identity. A dedicated service token and a Service Auth policy that includes only that token are required before delegated chat can reach the Worker. Existing service tokens for other applications must not be reused. `/health` remains the public bypass. Chat, credits, replay and MCP still require the project key or a delegated grant after Access succeeds.

`npm run mission:channel-preflight` reports whether the Access token, project credentials and credits probe are ready. It never prints secret values. Owner workspace routes still require the owner Access email assertion; a service token does not open the Studio workspace.
