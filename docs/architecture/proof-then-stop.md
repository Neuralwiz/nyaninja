# Proof-Then-Stop policy

Status: implemented policy primitive; runtime integration and hostile-execution validation are not yet established.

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

The caller must enforce the returned action below the model: revoke the experiment's permit, cancel pending steps, stop the executor and prevent retries/resumption under the same experiment identity. The primitive does not itself kill a process or prove that every runner is wired to it.

## Non-goals and limits

- A proof of one claim does not prove that the entire target is compromised.
- A stop decision applies to the exact experiment, scope and subject digests; a new experiment requires a new owner-authorized contract.
- A digest binds decision bytes; it does not authenticate the producer or prove the underlying observation.
- No scope expansion is permitted after a boundary stop.
- This primitive is not a general-purpose sandbox or authorization permit.

## Acceptance tests

The focused tests cover independent proof, mismatched evidence, immediate boundary/emergency stops, tamper rejection and journal identity fencing. Runtime permit revocation, queued-task cancellation, process termination and cross-runner enforcement remain separate integration gates.
