# Neuralwiz/agent repository retirement audit

Audit date: 2026-12-18
Source repository: `Neuralwiz/agent`
Target repository: `Neuralwiz/nyaninja`
Decision: **Do not import or deploy the standalone Agent application. Preserve only this audit as the migration record.**

## Executive decision

The `Neuralwiz/agent` repository is a separate, standalone Cloudflare application, not a missing NyaNinja Worker module. Its Wrangler configuration names a Worker `agent`, exposes `agent.cryptchat.chat`, creates a separate SQLite Durable Object class `AgentSession`, and calls back into NyaNinja only through a `MODEL_GATEWAY` service binding to `nyaninja-repair-control`.

Its own delegation design document explicitly says the authenticated NyaNinja-to-Agent delegated execution endpoint and service binding are not implemented. It therefore does not currently act as a delegated WebAgent runtime inside a NyaNinja parent Mission. Deploying it creates a second user-facing operator, another Mission/session identity, another journal, another history store, another auth boundary and a separate domain. That is exactly the split architecture NyaNinja is avoiding.

**Recommendation:** keep all future development in `Neuralwiz/nyaninja`. Do not deploy, bind, or import the standalone Agent Worker. Once the owner has reviewed this audit and any desired archive, the old repository can be archived or deleted. Retain the GitHub repository URL/commit SHA in this document or an export before deletion if future provenance matters.

## What was inspected

The full recursive source tree and the following implementation areas were reviewed:

- `wrangler.jsonc`, `package.json`, deployment workflow and repository README.
- `src/worker/index.ts`, `src/worker/session.ts`.
- `src/core/agent-loop.ts`, `browser-run.ts`, `security.ts`, `truth-policy.ts`, `tool-registry.ts`, `web-research.ts`, `terminal.ts`, `journal.ts`, `meta-critic.ts`, `review-gate.ts`, and shared contracts.
- `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/PORTING-MAP.md`, `docs/CHAT-RELIABILITY.md`, and `docs/architecture/nyaninja-mission-delegation.md`.

The old repo's own porting map says it already rebuilt concepts from NyaNinja, Ninja, Serpent, Serpent Omega, Planka and NinjaBuild behind its own contracts. It is not a clean upstream module collection to merge wholesale.

## Capability-by-capability disposition

| Area in `Neuralwiz/agent` | Decision | Reason / NyaNinja destination |
| --- | --- | --- |
| Standalone React chat UI and Agent product shell | **Do not port** | NyaNinja already owns the product UI and chat. Importing it creates a competing frontend and product identity. |
| `AgentSession` Durable Object, per-turn Mission ID, `agent:history`, standalone event journal | **Do not port** | NyaNinja already owns parent Mission, task graph, durable Mission store, run leases, checkpoints, idempotency, cost/work budgets and evidence ledger. A second session DO would split state and authority. |
| Agent → NyaNinja `MODEL_GATEWAY` service binding | **Do not port** | It is a reverse dependency from a separate Worker back into NyaNinja. NyaNinja already calls its model gateway internally. |
| `AgentModelGateway` model adapter | **Do not port** | It is a thin xAI Chat Completions adapter. NyaNinja has its own model contract, gateway, stream path, routing and spend controls. |
| Browser Run CDP adapter | **Do not port wholesale** | NyaNinja has its own browser adapter, Browser Run handoff, page agent, tab scope, stagnation guard, action policy, diagnostics and browser proof harness. The old adapter's per-operation CDP request interception is explicitly documented as not covering background requests between operations; it must not be treated as stronger isolation. |
| URL validation, owner-derived host scope and sensitive-field filtering | **Security review reference only** | These are useful review topics. Compare against NyaNinja's `browser-url-policy.mjs`, `web-agent-policy.mjs`, and `browser-tools.mjs`; port only a demonstrated missing test or invariant, not duplicate helper modules. |
| Exact-label browser actions and no-submit defaults | **Already represented / no port** | NyaNinja has a richer typed browser action contract, approval/policy checks, owner handoff and independent browser proofs. Preserve any concrete uncovered test case only. |
| Tool registry and JSON argument validation | **Do not port** | Duplicates NyaNinja's capability/tool registry, policy authorization and schema validation. |
| `truth-policy.ts` answer/receipt checker | **Do not port wholesale** | It is a smaller turn-local browser receipt validator. NyaNinja already has Mission evidence, source claims, RunJournal, independent verifiers and settlement gates. Compare specific uncovered claim classes if a test exposes a gap. |
| SHA-256 + HMAC event journal | **Do not port** | NyaNinja already has its own canonical RunJournal/evidence chain and Mission event persistence. Different event schema and signing key would fragment provenance. |
| Tool-less MetaCritic and review gate | **Do not port** | NyaNinja has its own skeptic/repair/verifier pipeline and evidence-bound completion semantics. The old review is advisory and does not provide an independent task-specific proof. |
| Public web research HTML scraper | **Do not port** | NyaNinja already has search/read tools with extraction, redirects, content limits, citations and untrusted-content handling. The old fetcher is a simpler implementation and is not an upgrade. |
| Terminal wrapper | **Do not port** | It delegates to a supplied runner and has no independent workspace jail, patch review, fencing or artifact verification. NyaNinja has a dedicated execution/sandbox/runner path. |
| Cloudflare Access JWT verifier | **Review as a security checklist only** | It may be useful for comparing an Access-protected standalone deployment, but NyaNinja's production auth boundary is different. Do not add a second Access-only gate without checking the actual NyaNinja owner/session auth and public product requirements. |
| Tests | **Do not copy wholesale** | Many test the old Agent-specific contracts. Translate only a narrowly identified missing invariant into the existing NyaNinja test harness. |

## Important findings / risks in the old repository

1. **Separate production identity:** Worker name `agent`, custom domain `agent.cryptchat.chat`, standalone UI and its own deployment workflow.
2. **Second state authority:** SQLite Durable Object `AgentSession` owns its own mission state, conversation history, browser session identity and event journal. It mints a new Mission ID per turn.
3. **No actual NyaNinja delegation yet:** the delegation document says NyaNinja owns parent Mission and Agent would own browser operations, but the authenticated delegated endpoint and NyaNinja-to-Agent service binding are not implemented.
4. **Reverse model dependency:** the Agent Worker calls NyaNinja's model gateway, so it is an additional runtime around NyaNinja rather than an independent capability that NyaNinja can invoke.
5. **Browser interception limitation:** its own security document acknowledges that temporary method interception is attached only during each short-lived CDP operation; background requests between operations are not covered.
6. **No general code workspace:** its own architecture marks local computer control and code workspace execution as not implemented.
7. **Separate credentials/configuration:** it requires an Agent journal signing secret and Cloudflare Access configuration. Do not copy its secrets or domain settings into NyaNinja.

## Safe retirement checklist

- [ ] Keep `Neuralwiz/nyaninja` as the only active product/runtime repository.
- [ ] Confirm NyaNinja production Worker, custom domain and bindings directly in Cloudflare before any cleanup.
- [ ] Search NyaNinja source, Wrangler config, GitHub workflows, Cloudflare service bindings and DNS for references to `agent` / `agent.cryptchat.chat`.
- [ ] Confirm no live production route, deployment workflow, external client or user data depends on the standalone Agent Worker.
- [ ] Export or archive the Agent repository if source provenance is desired.
- [ ] Only then archive/delete `Neuralwiz/agent` and remove its Worker/domain/secrets separately, after verifying they are not referenced. Do not remove NyaNinja's `AgentModelGateway` class: that is an internal NyaNinja model service and is unrelated to the separate Worker.
- [ ] Run NyaNinja CI and a bounded production smoke test after any infrastructure cleanup.

## Final disposition

No runtime code from `Neuralwiz/agent` is currently recommended for direct import. The most useful outcome of the review is a clear retirement boundary and a handful of security review topics—not another agent implementation.

This audit does not itself delete the old repository, Worker, DNS record, secrets or any data.
