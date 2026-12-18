# NyaNinja ↔ Agent: shared Mission and delegated web execution — superseded

> **Superseded design proposal. Do not implement or use as the current architecture.** The 2026-12-18 repository retirement audit establishes that `Neuralwiz/agent` is a separate standalone Worker and must not be deployed or imported as NyaNinja's WebAgent. NyaNinja WebAgent belongs inside `Neuralwiz/nyaninja` and must use its existing Operator, Mission, policy, browser adapter and RunJournal. This file is retained only to explain the rejected delegation design. See [Agent repository retirement audit](agent-repo-retirement-audit.md) and [WebAgent browser architecture](web-agent-v1.md).

Status: historical proposal; superseded by the repository ownership decision.

## Decision

NyaNinja is the authoritative coordinator for a user objective. Agent is a specialist web-execution runtime. They remain separately deployable Cloudflare Workers and keep their own bounded implementation details, but a delegated Agent run must not create a second user-level Mission.

- NyaNinja owns the parent Mission identity, objective, requirements, plan, task graph, policy, approvals, budget, project memory, evidence index, progress ledger, and final outcome.
- Agent owns browser-session mechanics: Browser Run/CDP, allowed-host enforcement, DOM observation, tab selection, live-view issuance, and safe browser interaction.
- Agent may retain an append-only operational trace for browser diagnostics. NyaNinja stores references to the exact Agent run and event digests. The operational trace is not a second source of truth for the parent Mission.
- Standalone Agent conversations remain supported and may own their own Mission when no parent NyaNinja Mission is supplied.

## Delegation contract

A future private service-binding adapter should use a versioned envelope:

```json
{
  "schema": "nyaninja/agent-delegation/v1",
  "missionId": "parent-mission-id",
  "projectId": "parent-project-id",
  "taskId": "compiled-task-id",
  "planDigest": "sha256-of-compiled-plan",
  "idempotencyKey": "stable-task-attempt-key",
  "goal": "bounded browser task",
  "allowedHosts": ["example.org"],
  "allowedActions": ["observe", "navigate", "click_read_only", "scroll", "back", "list_tabs", "select_tab"],
  "budget": { "maxActions": 8, "maxDurationMs": 90000 },
  "ownerContextDigest": "sha256-of-authorized-owner-intent"
}
```

The real implementation must validate every field server-side, enforce strict size/time/action limits, and derive executable capabilities from operator-owned bindings. Model-authored input may provide task arguments, never service URLs, credentials, capability names, or wider permissions.

The response is a typed execution receipt:

```json
{
  "schema": "nyaninja/agent-delegation-receipt/v1",
  "missionId": "parent-mission-id",
  "taskId": "compiled-task-id",
  "planDigest": "sha256-of-compiled-plan",
  "agentRunId": "agent-run-id",
  "status": "completed | waiting_owner | blocked | failed | unknown",
  "observations": [],
  "actions": [],
  "eventHeadDigest": "sha256-of-agent-event-head",
  "receiptSha256": "sha256-of-canonical-receipt"
}
```

Only `completed` means the bounded browser task returned. It does not mean the user's overall goal is verified. NyaNinja's independently configured verifier must evaluate the returned evidence. Missing, mismatched, stale, or unverifiable receipts become `not_run` or `unknown`, never success.

## Trust and safety boundaries

1. Agent page content, DOM, links, screenshots, and browser output remain untrusted data.
2. Browser navigation is restricted to owner-authorized hosts and public HTTPS URLs. Host expansion requires a new owner-authorized scope.
3. Read-only navigation and observation may be delegated within policy. Form submission, login, identity checks, payment, purchase, send, publish, destructive changes, and legal acceptance remain unavailable or require explicit owner handoff under the applicable policy.
4. Every meaningful browser action is followed by a fresh observation. A click is not proof of success.
5. The service binding is private transport, not sufficient authorization by itself. The implementation must authenticate delegation envelopes (for example with a short-lived HMAC signature), enforce replay/idempotency, and bind the signature to mission, task, plan digest, scope, budget, and expiry.
6. Never expose live-view URLs or browser session credentials in persistent Mission events. Store only safe references and short-lived delivery data.
7. Do not copy the xAI key into Agent or the browser. Preserve the existing private Agent → NyaNinja model-gateway path.
8. Avoid a recursive orchestration loop: Agent performs only the delegated browser capability; it must not start another NyaNinja Mission or call back into the parent coordinator during that delegated execution.

## Event and evidence flow

- NyaNinja commits a task in its compiled Mission DAG.
- Its trusted dispatcher resolves the configured Agent capability; the model cannot choose a service binding or broaden scope.
- Agent receives the parent Mission/task identifiers and performs bounded browser work.
- Agent emits an ordered operational trace. The adapter validates parent IDs, task ID, plan digest, idempotency key, scope, event sequence and digest chain.
- NyaNinja appends a delegation receipt and evidence references to its own journal/evidence ledger.
- An independent verifier checks the task's declared acceptance criteria against the returned observations/artifacts.
- Only a passed verifier result unlocks dependent tasks. `unknown`, `not_run`, `waiting_owner`, and `needs_human` remain distinct states.
- The Mission progress ledger classifies whether the browser task produced new evidence, resolved a failure, shifted a failure, stagnated, or regressed.

## Delivery phases

1. Define and test the envelope, receipt, signature, idempotency, and replay contracts as pure NyaNinja modules.
2. Add an Agent internal delegated-execution endpoint that accepts only authenticated envelopes and never creates a new parent Mission.
3. Add a private NyaNinja → Agent service binding and an operator-owned typed capability binding. Keep the existing Agent → NyaNinja model-gateway binding for standalone Agent conversations only.
4. Add independent verifier bindings for browser-task outputs and end-to-end tests with a real Browser Run session.
5. Make the NyaNinja chat able to launch, stream, cancel, and resume delegated browser tasks under the same Mission identity.
6. Confirm production deployment and a real same-Mission browser run before describing the integration as connected or live.

## Current implementation facts

The Agent repository currently has its own per-turn Mission ID, SQLite-backed append-only event journal, Browser Run client, and standalone chat loop. NyaNinja already has a Mission task dispatcher, compiled task graph, permits, evidence ledger, progress ledger, and research loop. The service binding currently documented in Agent is Agent → NyaNinja's model gateway. The reverse Mission delegation path described above is a target, not an existing live integration.
