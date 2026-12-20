# Adaptive Strategy Engine

## Purpose

The Adaptive Strategy Engine is a decision layer inside the existing Operator. It does not own a Mission, tool registry, scheduler, permission model, memory store or executor.

It observes the live tool registry, derives a content-addressed runtime capability snapshot, and recommends a materially different registered strategy after a tool failure. The selected alternative remains a recommendation: the ordinary tool schema validation, authorization, idempotency and execution boundaries still run for every call.

## Runtime contract

```text
trusted ToolRegistry + run capability allowlist
  -> environment snapshot + digest
  -> tool operation fails or is unavailable
  -> classify failure using execution-recovery
  -> derive exact project/task/failure/environment/evaluator/toolchain learning scope
  -> retrieve admitted causal lessons from existing project memory
  -> compare candidate capabilities/effects against failed tool
  -> rank eligible alternatives using scoped causal lessons + bounded tool receipts
  -> append adaptive.strategy_decision to the same RunJournal
  -> expose recommendation to the existing agent loop
  -> normal authorization + execution + independent verification
```

## Evidence boundaries

- Environment facts come only from the trusted registry and explicit run capability allowlist. Missing bindings remain unknown; the engine does not infer that a browser, shell, repository, account or network is reachable.
- Candidate routes must be registered, available and allowed by the current run's capability allowlist. A candidate must share a declared capability with the failed tool and cannot have a higher registered risk level. Shared effects alone do not qualify. If either tool declares advisory `observations`, both must also share an evidence type. This separates tools that share broad permissions, such as workspace source reads and asset budget inspection. Evidence types and executable contract digests are part of the strategy environment. Changing advisory metadata leaves the executable contract and idempotency records intact.
- Tool receipts describe tool operations, not completion of the owner's objective. Their history may weakly rank operational alternatives, but it is never promoted into a causal lesson or goal-level proof. Failed lesson lookups are recorded distinctly from a successful lookup that found no matching lessons.
- Cross-run learning uses the existing project-memory-backed `findCausalLessons` path. The engine derives exact project/task/failure/environment/evaluator/toolchain digests and accepts only admitted causal lessons whose intervention ID exactly names the candidate tool and whose discovery and holdout both passed. Lessons only add a bounded ranking signal; they never grant authority or replace current verification.
- A non-read operation that fails after execution, or has an unknown outcome, cannot be routed around automatically. Its exact effect must first be reconciled using read-only evidence.
- Authentication, authorization and owner-approval handoffs stop strategy switching. A strategy recommendation cannot grant permission or bypass a human boundary.

## Continuity

Every decision is appended to the existing hash-chained RunJournal and is therefore part of the same durable Mission history. The existing integrity-checked Agent checkpoint continues to preserve the model continuation point, while the journal preserves strategy decisions and tool receipts. No second checkpoint or strategy-memory database is introduced.

On resume, the runtime hydrates the same journal and checkpoint through the existing project Durable Object adapters. A stale workspace revision still invalidates the old reasoning checkpoint; strategy history does not authorize replay of a possibly completed side effect.

## Current implementation boundary

Implemented in this phase:
- runtime-derived capability/environment snapshot with SHA-256 digest;
- deterministic candidate filtering and ranking from registry metadata;
- same-run tool receipt history with explicit non-proof semantics;
- exact-scope retrieval of previously admitted causal lessons from existing project memory;
- bounded ranking influence only for lessons with matching project, task, failure, environment, evaluator and toolchain identity, and a candidate-matching intervention ID;
- conservative no-switch behavior for non-read failures and unknown effects;
- durable strategy decision receipts in the existing RunJournal;
- recommendations injected into the existing agent loop, with normal authorization retained;
- focused unit tests.

Not claimed yet:
- automatic baseline/candidate execution or causal experiment production;
- cross-project/global strategy transfer;
- statistical success probabilities;
- autonomous changes to policy, tool permissions or approval requirements;
- universal environment detection beyond configured runtime adapters and registry metadata.

The next safe integration is to produce controlled baseline/treatment experiments for concrete alternative tools using the exported exact-scope contract. No automatic experiment producer or global strategy transfer is claimed.

## Operator feedback and handoff

The Operator consumes settled tool receipts before the next serial action and before checkpointing. Identical parallel reads wait for the pending result. The progress ledger classifies nonzero exits, explicit failures and incomplete outputs even when transport succeeded. These outcomes inform ranking and trigger advice without replaying the operation. Freeze denials carry no new evidence. The causal parent is the specific receipt that crossed the threshold.

Reproduce with `node --test test/agent-loop.test.mjs` (batch feedback case).

The direct runtime now uses the Mission readiness projection. Run `node --test test/operator-feedback.test.mjs` to exercise a real file repair with a deterministic planner, a sensor hold with checkpoint resume and journal corruption. The open-plan guard accepts only new successful ledger evidence or a resolved failure. A successful recheck clears the failure streak for that action. A revision mismatch drops stale reasoning while retaining spent steps, tool calls, active time and freezes. Unavailable revision evidence blocks resume. Protocol recovery and finish-guard continuations share the existing checkpoint persistence path.

Run `node --test test/agent-long-mission.test.mjs test/agent-loop.test.mjs test/mission-inertia-controller.test.mjs` for repeated failures, changed revisions and interrupted verification. The Operator also fences new effects while the journal carries an ambiguous write. Read-only inspection and the original idempotency lookup remain available. A provider-backed completion can release that operation without executing it again. The Worker respects the hold before a reserved closing retest.

### Reproduction and limits

Run `node --test test/operator-feedback.test.mjs` for the package repair, hold, corruption, restart, mismatched reconciliation and changed call key cases. The tests use deterministic model adapters. The package test performs real file I/O. The ambiguous-write tests simulate a provider. The fence depends on persisted operation receipts and does not discover effects outside the journal. Without a trusted reconciliation path, an ambiguous write needs human investigation. Next, exercise the same cases against a staging coordinator with durable storage and a provider-backed verifier. No live model or provider autonomy claim is made.

Run `node scripts/operator-cold-restart.mjs` with Node 24 for a local process boundary test. A failing port check triggers a file edit. The first process exits at the next planning step. A second process hydrates the journal, checkpoint and idempotency records using the production store adapters over temporary SQLite. It must recheck the port, return to normal readiness and finish without another edit. This tests a crash after a checkpoint. The ambiguous-write tests above cover the earlier window before acknowledgement.
