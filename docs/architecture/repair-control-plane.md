# Repair Control Plane (Cloudflare)

## Scope

The Worker is the authenticated HTTP edge. A SQLite-backed Durable Object is the authoritative coordinator for each project. The existing Runner Bridge remains the only job state machine; this layer adds transport and durable runtime wiring rather than a second queue or lifecycle.

## Components

- `src/runner/worker.mjs`: Worker entry point.
- `src/runner/worker-api.mjs`: bounded JSON API, role authentication and project routing.
- `src/runner/repair-coordinator.mjs`: one `RepairCoordinator` Durable Object per project.
- `src/runner/durable-object-store.mjs`: synchronous SQLite-backed DO KV adapter for runner job state.
- `src/core/durable-object-journal-store.mjs`: append-only RunJournal adapter using the same DO SQLite KV with a separate `nyaninja:journal:` prefix.
- `src/core/durable-object-agent-idempotency-store.mjs`: atomic, bounded tool-call idempotency records using the same DO SQLite KV with a separate `nyaninja:agent-idempotency:` prefix.
- `src/runner/runtime-factory.mjs`: hydrates the project RunJournal and injects the durable tool-idempotency adapter before composing the NyaNinja runtime.
- `src/runner/runner-bridge.mjs`: authoritative job lifecycle, lease capabilities, signed receipts and independent-verifier gate.

The Worker routes a project ID to `REPAIR_COORDINATOR.getByName(projectId)`. Job state is private to that project's DO instance. No runner capability or receipt-signing key is placed in the job specification. The Worker passes an explicit allowlist of HTTP-edge bindings to the request handler; that handler cannot read the receipt key. The Durable Object constructor consumes the signing key, and the HTTP API never returns it.

The same project DO also stores the RunJournal and agent tool-idempotency records under separate key prefixes. Its internal RPC methods `appendJournalEntry` and `listJournalEntries` hydrate the journal before any append; `getAgentIdempotency`, `createAgentIdempotency` and `updateAgentIdempotency` back the agent loop's atomic execution records. `createProjectNyaNinjaRuntime` requires both remote adapters. These methods are DO-binding RPC only and are not exposed as public HTTP routes.

A tool call is reserved with an execution ID and bounded lease before its side effect starts. A concurrent duplicate sees `in_progress` while the lease is live. A completed call is `duplicate` after restart. An expired `started` record becomes `unknown` and is never automatically replayed. This is tool-call recovery, not yet full mission/task dispatch recovery.

## Authentication

Set secrets before exposing the Worker:

- `OPERATOR_API_TOKEN`: bearer credential for enqueue and job inspection.
- `RUNNER_CREDENTIALS_JSON`: JSON object mapping pre-provisioned runner IDs to unique bearer credentials, for example `{"runner-linux-01":"<random-secret>"}`.
- `VERIFIER_CREDENTIALS_JSON`: separate JSON object mapping verifier IDs to unique bearer credentials.
- `RUNNER_RECEIPT_SIGNING_KEY`: base64 encoding of exactly 32 random bytes, used only inside the Durable Object.
- `MISSION_CAPABILITY_PROFILES_JSON`: optional non-secret trusted Worker/DO environment variable containing the approved capability-profile JSON array used to compile mission plans. It is not accepted from API request bodies. When this variable and the matching executor/verifier JSON are all absent, the Worker uses the reviewed workspace production profiles. Partial or malformed configuration still fails closed.
- Optional `RUNNER_RECEIPT_KEY_ID`: receipt key identifier; keep stable while receipts signed with that key remain verifiable.

Runner and verifier credentials are checked with constant-time byte comparison. Their identities are supplied in `X-Runner-Id` and `X-Verifier-Id`; an identity without a provisioned credential is rejected. Rotate credentials by replacing the corresponding secret mapping. Do not put credentials in source, Wrangler vars, job payloads, logs or artifacts. The Worker also validates that the operator token and every runner/verifier credential are globally unique, including across identities within one role. Any collision or malformed identity map fails closed with HTTP 503 before coordinator access; distinct identity headers alone are not treated as credential separation.

## HTTP contract

All request bodies are JSON objects and are limited to 64 KiB. Responses are marked `no-store`.

| Method and path | Role | Operation |
|---|---|---|
| `GET /health` | public | Minimal liveness only |
| `POST /v1/projects/:projectId/jobs` | operator | Idempotent enqueue |
| `GET /v1/projects/:projectId/jobs/:jobId` | operator | Read job state and evidence |
| `POST /v1/projects/:projectId/runner/claim` | runner | Claim one supported queued job |
| `POST /v1/projects/:projectId/runner/jobs/:jobId/heartbeat` | runner | Extend the job-scoped lease |
| `POST /v1/projects/:projectId/runner/jobs/:jobId/result` | runner | Submit source/evaluator-bound result |
| `POST /v1/projects/:projectId/verifier/jobs/:jobId/start` | verifier | Begin independent verification |
| `POST /v1/projects/:projectId/verifier/jobs/:jobId/complete` | verifier | Close with pass/fail/reconciliation evidence |
| `POST /v1/projects/:projectId/missions` | operator | Create a durable mission |
| `POST /v1/projects/:projectId/missions/:missionId/messages` | operator | Append a message without changing mission state |
| `POST /v1/projects/:projectId/missions/:missionId/understanding` | operator | Commit the understanding transition |
| `POST /v1/projects/:projectId/missions/:missionId/plan` | operator | Compile against trusted profiles and persist immutable plan/digest |
| `POST /v1/projects/:projectId/missions/:missionId/execution` | operator | Start only with the exact committed plan digest |
| `GET /v1/projects/:projectId/missions/:missionId` | operator | Read mission projection and ordered event stream |

The claim response contains a one-job, expiring capability. The runner must keep it in memory only, never log it, and present it for heartbeat/result submission. The verifier has a separate identity and credential; a runner cannot verify its own result.

## Deploy and configure

This repository now has a standalone `wrangler.jsonc` for the control-plane Worker. It creates a new SQLite-backed Durable Object namespace through migration `v1`. It does not alter any other Cloudflare Worker or namespace.

Install/use Wrangler 4, then configure secrets interactively:

```sh
npx wrangler@4 secret put OPERATOR_API_TOKEN
npx wrangler@4 secret put RUNNER_CREDENTIALS_JSON
npx wrangler@4 secret put VERIFIER_CREDENTIALS_JSON
npx wrangler@4 secret put RUNNER_RECEIPT_SIGNING_KEY
npx wrangler@4 deploy --config wrangler.jsonc
```

Generate each secret outside the repository. The receipt key must be base64 for 32 cryptographically random bytes. The two credential-map secrets must be JSON objects whose values are independent random strings of at least 32 characters. Configure `MISSION_CAPABILITY_PROFILES_JSON` separately as a non-secret Worker variable in the Cloudflare dashboard (or add the reviewed value to the Wrangler `vars` configuration). Its value must be a JSON array of explicitly approved profiles; each profile needs `id`, `version`, `permissions` and `maxRisk`. Do not deploy an empty or permissive placeholder profile list: plan commits must remain unavailable until the real capability contract has been reviewed and configured.

## Deliberate non-claims

This slice contains code for the control-plane state machine, project-scoped durable RunJournal, mission plan commit gate and agent tool-idempotency adapter. It does not prove that the Worker/DO has been deployed with these latest changes, that all five required configuration values are provisioned, that a production Operator is invoking `createProjectNyaNinjaRuntime`, or that a runner VM/container has been provisioned. It also does not transfer candidate artifacts, execute repairs in the deployed control plane, or deploy repaired projects. A successful `/health` response proves only Worker liveness. A production repair still requires a separately provisioned ephemeral runner and independent verifier, with artifact digest verification and real-project end-to-end evidence.
