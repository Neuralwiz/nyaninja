# External agent loop

Status: client and contract implemented in source. Production still uses the previously deployed Worker until this change is released.

External development agents can use the deployed NyaNinja Worker as an execution environment without receiving `XAI_API_KEY` or other Worker secrets.

## Existing authorized path

1. Mint a new `projectId` and `projectAccessKey` the same way Studio does. The first authorized request claims that isolated project.
2. Start work with `POST /api/chat` using `x-nyaninja-project-key`, `projectId`, `missionId` and `clientMessageId`.
3. Follow progress from the SSE stream or `GET /v1/projects/:projectId/missions/:missionId/live`.
4. Read the durable journal with `GET /v1/projects/:projectId/missions/:missionId/replay`.
5. Read workspace files, project memory and `/api/credits` with the same project key.
6. Send a later owner message on the same `missionId` to continue.

Unauthenticated chat, credits and mission reads fail closed. A wrong project key is denied. Commander routes that require `OPERATOR_API_TOKEN` are not an external-agent path.

## Bounds

- Delegation depth is 1. A nested `x-nyaninja-delegation-depth` or `delegationDepth` other than `1` is rejected with `DELEGATION_DEPTH_EXCEEDED`.
- Mission model spend stays on the existing durable Mission budget.
- The client in `scripts/run-external-agent-mission.mjs` refuses to start when remaining credits are below `NYANINJA_MAX_SPEND_USD`.
- Replay proves journal integrity. `outcomeVerification` remains `not_asserted` until an independent verifier checks the claim.
- Public source listing is not a content search. `github_inspect_public_source` accepts `query` for a bounded content search over verified snapshot files.

## Client

```bash
NYANINJA_PROJECT_ID=... NYANINJA_PROJECT_KEY=... \
  node scripts/run-external-agent-mission.mjs "Inspect GET /health in Neuralwiz/nyaninja"
```

The project key stays in the caller environment. It is not a Worker secret and must not be committed.
