# Tool execution contract

NyaNinja tools are registered in the existing `ToolRegistry` and executed by the existing Mission/agent loop. This document describes the contract boundary; it does not introduce another registry, scheduler, journal, or agent runtime.

## Contract identity

Every registered tool exposes a SHA-256 `contractDigest` over the versioned, executable metadata:

- tool name and version;
- description;
- risk class;
- required capabilities and declared effects;
- approval policy and idempotency mode;
- timeout, concurrency and active-budget pause semantics;
- input and output schemas.

The digest is stable for the same contract and deliberately excludes runtime availability. A tool becoming temporarily unavailable does not change what the tool means. A change to executable semantics or its schema does change the digest.

The model-facing tool descriptor exposes this digest. The trusted authorization call and idempotency record also receive it, so policy and recovery adapters can bind decisions to the exact registered contract. Every corresponding tool receipt in the existing SHA-256 RunJournal also carries the digest as a first-class, hash-chained field; journal hydration and verification validate its format. Browser tools registered in the same ToolRegistry inherit this automatically without a separate browser registry. The digest is an identity/provenance value, not a signature, permission, or proof that a handler is safe. On recovery, a completed legacy record without a digest or a record with a different digest is treated as unknown and its old output is never replayed. A started record is first checked against its execution lease: a live lease remains in progress, while an expired lease becomes unknown without re-execution. This preserves concurrency fencing while refusing to trust stale terminal results.

## Execution boundary

The existing loop remains authoritative:

1. Model selects a registered tool and supplies arguments.
2. Runtime validates arguments against the trusted input schema.
3. Runtime checks capability availability and calls `authorizeTool` with risk, effects, approval policy, idempotency mode and contract digest.
4. Approval requirements are enforced before execution.
5. The loop persists the idempotency record before invoking the handler.
6. The handler receives a stable idempotency key, operation ID and execution ID.
7. Output is checked against the declared output schema before it is accepted.
8. The result is recorded in the existing RunJournal and transformed for model context through the existing `toModelOutput` hook.

Timeouts and interrupted mutating calls remain `unknown` until reconciled; they must never be treated as proof of failure or blindly repeated. The contract digest does not replace idempotency keys, durable storage, fencing, authorization or independent verification.

## Context hygiene

Adapters should return a compact model view through `toModelOutput` and a separately bounded receipt view through `toReceiptOutput`. Large DOM trees, screenshots, stack traces and binary data should remain behind bounded references or purpose-built follow-up reads. The Mission loop also applies its tool-observation compaction limit to transformed output on both fresh execution and idempotent replay, while preserving browser image parts. The compact view should identify:

- observed status and a short factual summary;
- stable element/resource references where follow-up is possible;
- evidence or receipt identifiers;
- whether additional detail is available;
- uncertainty and recovery requirements.

Page content and tool output are untrusted observations, not instructions. Sanitization and bounded output remain adapter responsibilities.

## Result states

Keep execution and verification distinct. A handler returning successfully establishes that the handler returned; it does not establish that the intended external effect occurred. Mutating operations should be independently observed or reconciled before a Mission can claim the outcome is verified.

Recommended vocabulary:

`started` → `completed` / `failed` / `unknown`

Then, where the task requires it:

`observed` → `verified` / `not_verified` / `needs_human`

Do not promote `unknown`, `not_run`, or a missing receipt into success.

## Non-goals

- MCP is an optional transport/discovery integration, not the policy or execution authority.
- No second tool registry, agent loop, operation journal, or Mission state machine is introduced.
- The fingerprint alone does not provide durable idempotency, sandboxing, cryptographic attestation, or external-effect reconciliation.
