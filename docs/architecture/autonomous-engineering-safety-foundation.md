# Autonomous engineering safety foundation

Status: isolated core primitive; integrated in mainline PR, but not production-enabled or wired to trusted evidence collection.

## Purpose

This slice adds a deterministic, fail-closed evaluator for self-development promotion evidence. It is designed to compose with the existing Mission Core, RunJournal, requirement coverage, repair verification and Runner evidence. It does not create another agent, scheduler, journal, workspace or permission system.

## Promotion contract

A candidate is identified by:

- repository;
- pinned base commit;
- distinct candidate commit;
- SHA-256 digest of the candidate change set;
- candidate author identity.

Promotion evidence must cover four independent categories:

1. tests and build correctness;
2. security and permission boundaries;
3. expected behavior;
4. regression comparison against the baseline.

Every check must bind to the exact base commit, candidate commit and change digest. Each check declares an evidence digest and verifier identity. The independent review must bind to the same candidate and use a reviewer identity distinct from the author and all check verifiers. A rollback strategy and evidence digest are mandatory.

The evaluator emits a canonical `nyaninja/self-development-gate-receipt/v1` with a SHA-256 receipt digest. Missing categories, `unknown`, `not_run`, failed checks, stale candidate bindings, non-independent review or unverified rollback cannot produce approval.

## Critical trust boundary

**This evaluator validates evidence shape and binding; it does not authenticate evidence producers.** A SHA-256 string supplied by an untrusted caller is not proof that CI ran, that a reviewer inspected a diff, or that rollback was exercised.

Therefore this module is deliberately a pure core function and is not registered as a model-callable tool in this slice. The next integration must collect evidence from trusted sources:

- exact-head CI workflow runs and job conclusions;
- the independent verification orchestrator and its persisted Mission receipts;
- review identity and review result from an authenticated review workflow;
- a rollback rehearsal bound to the same base/candidate/change digest.

The collector must authenticate each source, reject stale or mismatched identities, and only then call `evaluateSelfDevelopmentGate`. Model-authored claims and free-form chat summaries are never evidence providers.

## Authority boundaries

This module does not execute tests, authorize capabilities, create branches, merge pull requests, promote artifacts or deploy. Those actions remain in the existing trusted adapters and release policy. A passing evaluation is a prerequisite signal, not a deployment command.

## Integration sequence

1. Bind exact-head CI and test results to a candidate Change Capsule.
2. Collect security, behavior and regression receipts from the existing verification pipeline.
3. Add authenticated independent review evidence.
4. Exercise and record a rollback rehearsal against the pinned baseline.
5. Persist the gate receipt in the existing Mission event/journal lineage.
6. Only then connect the result to the existing release approval boundary.

Until those integrations exist, the evaluator must remain dormant and cannot authorize a production change.
