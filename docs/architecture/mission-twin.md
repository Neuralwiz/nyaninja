# Mission Twin: paired shadow evaluation

## Purpose

Mission Twin evaluates whether a candidate execution strategy is measurably better than a baseline without allowing the candidate to grade itself or changing production policy. It applies Sovereign's controlled comparison, observed-state reconciliation and golden/holdout discipline to NyaNinja's existing Operator runtime.

This is an evidence evaluator, not another scheduler, runner, memory store or mission owner.

## Contract

A comparison contains two paired cohorts:

- **Development pair:** baseline and candidate run against the exact same immutable project snapshot, fixture, policy, toolchain and resource budget.
- **Holdout pair:** the same two strategy identities run against a separate snapshot and fixture cohort, while policy, toolchain and budget remain fixed.

Each trial is bound to:
- strategy digest;
- snapshot, fixture, policy, toolchain and budget digests;
- bounded outcome metrics (quality, safety violations, regressions and cost);
- source evidence with explicit provenance;
- a digest of the exact outcome.

The baseline and candidate must share every protocol digest inside a pair. The holdout must be a distinct snapshot and fixture cohort. A comparison with mismatched conditions is rejected rather than normalized into a score.

## Evidence and decision rules

1. Every trial must include observed evidence. Inferred and synthetic evidence remain explicitly labelled and cannot substitute for observed evidence.
2. An independently configured verifier must return a passed receipt bound to the exact outcome digest and snapshot digest, with an explicit verifier identity.
3. Candidate dominance requires a minimum quality gain while safety violations, regressions and cost do not increase.
4. The candidate must dominate on both development and holdout. A development-only gain, tradeoff, tie or inconclusive verifier result cannot qualify it for pattern learning.
5. The evaluator reports eligibility only. It never promotes a pattern, changes a verifier, changes policy or deploys code.

The Operator exposes `evaluateMissionTwin` only as a runtime operation backed by the configured trusted `verifyMissionTwinTrial` adapter. Each decision is appended to the same RunJournal as `mission.twin_evaluated`; the result includes that journal receipt. Missing verifier configuration fails closed.

## Current boundary

Implemented:
- immutable paired protocol validation;
- separate development and holdout cohorts;
- explicit observed/inferred/synthetic provenance;
- exact result/snapshot digest verification;
- Pareto-style safety, regression and cost constraints;
- minimum quality improvement threshold;
- shared Operator runtime entry point and RunJournal decision receipt;
- deterministic tests for mismatched snapshots, synthetic-only evidence, verifier mismatch, tradeoffs and holdout failure.

Not claimed:
- automatic execution of baseline/candidate runs;
- automatic creation of golden or private holdout fixtures;
- statistical confidence intervals or repeated-run reliability estimates;
- automatic Pattern Engine promotion or global reuse;
- automatic deployment or production policy changes.

The next integration should have the existing Mission dispatcher produce paired trial receipts from the same materialized snapshot, then feed them into this evaluator. Golden cases and a private/rotating holdout should be managed as test fixtures, not as a second execution engine. Until that producer exists, Mission Twin is a connected, testable evidence gate—not an autonomous A/B runner.
