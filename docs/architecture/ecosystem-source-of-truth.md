# Ecosystem source-of-truth and selective adaptation

Status: canonical architecture rule for NyaNinja.
Owner: NyaNinja repository and its single Operator/Mission architecture.
Last reviewed: 2026-12-18.

## Purpose

Prevent repository, product, runtime, and agent-boundary confusion. NyaNinja is the only development home for the NyaNinja WebAgent. Other repositories are references or separate products; they do not become runtime dependencies merely because they contain useful code.

This document is the decision authority when older project names, workers, documentation, or architectural proposals conflict. The code and current executable call paths determine implementation status; this document determines ownership and reuse policy.

## Product and repository ownership

| Name | Role | What to use it for | What not to do |
|---|---|---|---|
| **NyaNinja** — `Neuralwiz/nyaninja` | Primary engineering system and sole home of NyaNinja WebAgent | One Operator, Mission/task graph, capability registry, policy, journal/evidence, project workspace, browser/research, execution, repair and verification | Do not create a second operator, browser agent runtime, journal, project registry or mission scheduler |
| **WebAgent** | A capability family inside NyaNinja, not a separate product/repository | Public web research, Browser Run, page perception/actions, login handoff, bounded navigation, evidence capture and browser-task verification | Do not route work to `Neuralwiz/agent` or create a separate WebAgent service by default |
| **Ninja** — `Neuralwiz/Ninja` | Separate product | Its own product/runtime and selected proven ideas that can be adapted into NyaNinja | Do not merge product identity or copy Ninja-specific storage/runtime contracts |
| **Agent** — `Neuralwiz/agent` and Worker `agent` | Retired experiment / legacy reference candidate | Read-only historical reference while completing dependency, data and infrastructure retirement checks | No new features, no new NyaNinja dependency, no second production agent, no blind code port |
| **Serpent** — `Neuralwiz/serpent` | Historical source of policy, recovery and browser-agent experiments | Extract general invariants and test ideas; re-express them using NyaNinja contracts | Do not import its Mission state, worker routes, runtime or journal as a second authority |
| **Serpent Omega** — `Neuralwiz/serpent-omega` | Historical adversarial evaluation / candidate-selection experiments | Reuse the ideas of independent critique, frozen baselines, candidate comparison, flake checks, mutation resistance and rollback-on-regression | Do not treat its small static diff scanner as a sufficient security review or copy its Node worktree runner into Worker runtime |
| **Planka / NinjaBuild / other projects** | Historical sources or separate systems | Only specific, justified algorithms and safety invariants | No bulk ports, hidden service bindings, or unreviewed runtime coupling |

## NyaNinja owns the whole execution truth

The canonical flow is:

`owner intent → NyaNinja Operator → compiled Mission/task graph → policy/permit → typed capability → adapter/executor → NyaNinja journal + evidence ledger → independent verifier → exact artifact/outcome`

The model proposes; executable NyaNinja policy authorizes; a typed adapter executes; NyaNinja records the result. Browser tasks, research, terminal jobs, project edits, builds, and verification remain capabilities under the same owner intent and Mission identity.

Rules:
1. One authoritative Operator and one Mission identity for a user goal.
2. One canonical project/workspace identity and its existing persistence boundary.
3. One authoritative append-only event/journal path and evidence ledger; adapters may emit typed receipts but may not create parallel truth stores.
4. Tool registries, policy, idempotency, budgets, approval, cancellation, recovery and verification are owned by NyaNinja.
5. A specialist may be a bounded capability implementation, never a competing autonomous product loop.
6. A delegated adapter must receive a typed, authenticated, least-privilege task envelope and return a source-bound receipt. Delegation is not a license to create a nested Mission or broaden scope.
7. No success is inferred from model prose, a click, a tool invocation, a build exit code alone, or an unverified external side effect. Missing, stale, contradictory or unbound proof stays `not_run`, `unknown` or `needs_human`.

## What to adapt from the legacy systems

These are design adaptations, not claims that every feature is already implemented end-to-end.

### From Agent (the abandoned separate WebAgent attempt)

Useful ideas:
- Observe → decide → act → re-observe as the browser interaction rhythm.
- Owner-derived host scope; page content and DOM are untrusted observations, never authority.
- Exact visible-label interactions and sensitive-field exclusion.
- Persistent browser-session identity separated from short-lived CDP connections.
- Clear distinction between `completed`, `unknown`, `waiting_owner` and independently `verified`.
- A separate, tool-less consistency review that cannot authorize actions or promote verification.

NyaNinja adaptation:
- Use the existing Browser Run adapter, `page-agent.mjs`, browser policy, host policy, tab scope, owner permits, Mission journal and evidence pipeline.
- Improve the existing browser capability in place. Do not import AgentSession, its conversation-scoped DO, standalone chat loop, HMAC journal, service-binding topology or product UI.
- Preserve NyaNinja's richer project/terminal/build/game capabilities and its single Mission/task model.
- Treat the old Agent repo as frozen reference material; it is not a required dependency or a source of runtime truth.

### From Serpent

Useful ideas:
- Executable risk classes and fail-closed approval decisions.
- Exact action/intent binding; an approval should authorize only the exact proposed operation and payload.
- Recovery classification that treats an interrupted in-flight external action as uncertain and reconciles before retry.
- Deterministic truth validation that checks claims against receipts.
- Explicit separation between policy decisions and model suggestions.

NyaNinja adaptation:
- Extend the existing NyaNinja write-scope, approval-gate, capability authorization, Mission fencing and evidence-bound answer policy only where a demonstrated gap exists.
- Keep permits and approvals bound to exact mission/task/revision/digest/scope/expiry and single-use semantics where applicable.
- Route recovery through NyaNinja's existing Mission/Runner lease and fencing model; never add a second recovery state machine.
- Do not copy Serpent's status enums, storage model, Worker routes or tool contracts verbatim.

### From Serpent Omega

Useful ideas:
- Independent adversarial review after candidate execution.
- Frozen evaluation rules and protected test/security/verifier surfaces.
- Baseline-versus-candidate evaluation with the same checks.
- Repeat checks for flaky results and mutation/self-attack tests.
- Restore or discard a regressing candidate rather than silently promoting it.

NyaNinja adaptation:
- Build on existing candidate selector, repair agent, Skeptic ratchet, write-scope policy, CI gates and requirement-to-proof evidence.
- A critic may flag concerns; it cannot grant permissions, edit the candidate, rewrite receipts or turn insufficient evidence into a pass.
- A static diff heuristic is advisory only. Security promotion requires trusted diff/effect analysis plus the actual test, sandbox, verifier and approval gates.
- Preserve an immutable baseline and compare exact source/artifact digests. A candidate may not modify the rules used to evaluate itself.

## Reuse decision protocol (mandatory before every cross-project port)

For every proposed capability, write down:

1. **Owner outcome:** what user-visible NyaNinja outcome is currently missing?
2. **Existing path:** exact NyaNinja entry point, module, policy, store, journal and tests already responsible.
3. **Source evidence:** exact source repository, commit, file and test demonstrating the idea works. A README or roadmap alone is not proof.
4. **Decision:** choose exactly one — `reuse`, `connect`, `repair`, `adapt`, `replace`, or `reject`.
5. **Contract mapping:** NyaNinja input/output schemas, risk/effects, identity, persistence, idempotency, cancellation, budget and evidence semantics.
6. **Security review:** untrusted input, secrets, filesystem/network scope, approvals, replay, retries, race conditions and recovery.
7. **Verification:** focused unit tests, integration tests, adversarial tests and exact end-to-end proof required.
8. **Removal plan:** identify any old implementation, duplicate binding, route, Worker, data store or flag made obsolete.
9. **Status language:** label separately as designed, implemented, connected, tested, live and independently verified.

If the current NyaNinja path already provides the outcome, improve or repair it instead of creating another abstraction. If no measurable user outcome or testable acceptance criterion exists, do not port it.

## WebAgent acceptance direction

The NyaNinja WebAgent should continue to improve along these connected dimensions:

- **Perception:** DOM, accessibility semantics, visible state, frames, screenshots and page changes; clearly label which modality was actually used.
- **Research:** multi-source discovery, source quality, citations, freshness, extraction and contradiction handling.
- **Interaction:** typed actions, exact target identity, scoped tabs/hosts, re-observation, stagnation detection and safe recovery.
- **Owner handoff:** login and sensitive steps are handed to the owner; never claim authenticated state unless observed and evidenced.
- **Safety:** page prompt-injection isolation, sensitive-field filtering, action-risk classification, exact-payload approval and no silent submission.
- **Continuity:** same Mission identity, durable leases/fencing, idempotency and reconcile-before-retry after uncertain outcomes.
- **Proof:** each action has a receipt; task completion requires task-specific acceptance evidence; overall goal verification is independent.
- **UX:** chat-first, concise streaming activity and clear owner control; no separate Agent dashboard or second conversation history.

These are target quality dimensions. A dimension is not considered delivered until its code path, tests and runtime evidence are recorded.

## Legacy Agent retirement gate

The repository and Worker are separate assets and must be retired separately.

Before deleting `Neuralwiz/agent`:
- preserve an immutable archive/tag or export and record the exact commit;
- inspect open PRs, issues, releases, branches, GitHub Actions, secrets references, webhooks and external consumers;
- confirm no NyaNinja or Ninja build, deployment, package, service binding or automation depends on the repository;
- inventory unique algorithms/tests and record the keep/adapt/reject decisions in this document or a linked migration record.

Before deleting Worker `agent` or `agent.cryptchat.chat`:
- confirm traffic, Access policy, DNS/custom-domain ownership, service bindings, routes and scheduled triggers;
- inspect Durable Object classes/namespaces, stored sessions, retention and any required export;
- verify no external client or user still depends on it;
- remove or redirect dependencies first, then disable traffic and observe, then delete only after an explicit reviewed data-retention decision.

Do not delete the Worker, custom domain, Durable Object namespace/data, or repository as one combined blind action. NyaNinja production and its Durable Object namespaces must remain untouched by this retirement.

## Change-control invariant

Every future architecture review and implementation plan must name the target repository and product explicitly. If the task is NyaNinja WebAgent work, the target is always `Neuralwiz/nyaninja`. References to Agent, Serpent, Omega, NinjaBuild or Planka must be labeled as source/reference material, never as the implementation target unless the owner explicitly changes product direction.
