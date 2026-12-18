# Proof-Then-Stop policy

Status: policy primitive and local Mission scheduler stop integration implemented on PR branch; remote Runner cancellation, durable permit revocation and end-to-end hostile-execution validation are not yet established.

## Purpose

A bounded experiment must stop as soon as the authorized claim has been independently proven. It must not continue exploring the same proven boundary merely to accumulate more demonstrations.

## Decision order

1. **Emergency stop:** halt immediately on a trusted emergency signal.
2. **Boundary stop:** halt immediately when a trusted adapter reports that execution crossed its declared scope or isolation boundary.
3. **Proof stop:** halt when a reproduction receipt and an independent-verification receipt prove the same claim against the same scope and subject digests.
4. **Otherwise:** continue only within the already-authorized experiment budget. Missing, mismatched, stale or non-independent proof is not a proof stop.

Emergency and boundary signals take precedence over proof. They do not wait for an independent reproduction.

## Independent proof requirements

The proof-stop decision requires both receipts to have status `passed`, the same claim ID, scope digest and subject digest, and distinct run IDs, producer IDs and trust domains. Each receipt must carry an evidence digest. A model assertion or a single executor's output cannot satisfy this contract.

## Enforcement contract

`src/core/experiment-stop-policy.mjs` is a deterministic policy primitive. It produces a content-digested decision and a continuation guard that rejects missing, altered or stopped decisions. The journal helper records a non-stop decision in the existing RunJournal; stop decisions are returned to the trusted caller so it can revoke the run permit and cancel queued work.

The Mission task scheduler now accepts a stop decision from an executing task, validates its decision digest and Mission identity, aborts its run-level signal, prevents dependent tasks from being dispatched, and returns a terminal `stopped` result. An optional trusted `verifyExperimentStopDecision` adapter must independently validate the evidence; without it, the scheduler still stops conservatively but reports `proofVerified: false`. The stop callback is passed to the executor, not to model-authored prose.

This is not yet a complete remote kill switch. The scheduler's abort signal is cooperative; a detached Runner job may continue unless the coordinator revokes its permit/fence and explicitly cancels that job. Durable stop journaling, permit revocation, queued Runner cancellation, remote process termination and retry/resume fencing must be integrated and tested before production use.

## Non-goals and limits

- A proof of one claim does not prove that the entire target is compromised.
- A stop decision applies to the exact experiment, scope and subject digests; a new experiment requires a new owner-authorized contract.
- A digest binds decision bytes; it does not authenticate the producer or prove the underlying observation.
- No scope expansion is permitted after a boundary stop.
- This primitive is not a general-purpose sandbox or authorization permit.

## Acceptance tests

The focused tests cover independent proof, mismatched evidence, immediate boundary/emergency stops, tamper rejection and journal identity fencing. Runtime permit revocation, queued-task cancellation, process termination and cross-runner enforcement remain separate integration gates.
