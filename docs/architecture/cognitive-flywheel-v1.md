# Cognitive Flywheel v1

Status: wiring over the existing Operator, RunJournal, Pattern Engine, Cognitive Skill Engine, Prediction Calibration, Research Frontier, Causal Learning, Evolution Cycle and Intelligence Pulse. Not a second intelligence engine or memory store.

## Closed chain

`prediction → observed investigation outcome → prediction resolution → independent verification → skill crystallization → Project Memory → later Operator retrieval → observed reuse outcome → calibration / re-verification`

A real failure is the literal path miss. Recovery is a different observation class. A degraded strategy that repeats the failed literal read stays unverified and is not admitted. Causal Learning admits the recovery only when discovery and unseen holdout cases agree. Evolution Cycle compares the recovered strategy with the degraded repeat and does not promote repository changes.

If later reuse worsens the verified outcome, the skill is marked for re-verification and withheld from retrieval.

## Connection map

| From | To | Runtime effect |
|---|---|---|
| Investigation receipts | Prediction Calibration | Runtime records the forecast before the observation; closure without that forecast leaves calibration `not_run`. Each run gets its own forecast id |
| Resolved prediction / friction / skill outcome | Intelligence Pulse | Evidence digest wakes a new pulse after an earlier completed pulse |
| Pulse | Research Frontier | Calibration samples adjust uncertainty; verified friction and skill re-verification become questions |
| Frontier question | Investigation runtime | Recovery experiment is the selected observation class, not a repeated literal read |
| Operator / Mission completion | Investigation runtime | An identifiable investigation goal with a source observer is observed after the forecast and independently verified. Commander passes the Mission goal into the task graph |
| Matched discovery + holdout | Causal Learning | Lesson admitted only with independent digest attestation |
| Recovered vs degraded scores | Evolution Cycle | Degraded candidate stays ineligible |
| Independently verified recovery | Cognitive Skill Engine | Admission fail-closed without re-observation |
| Proven skill | Project Memory | Same project/tenant restore after restart |
| Restored skill | Operator | Retrieval is journaled as untrusted reference data |
| Later worsened outcome | Skill lifecycle | Re-verification; reuse limited |
| Project workspace | Investigation observer | Project runtime can re-read workspace files for independent verification |

## Pulse wake

Pulse identity follows an evidence digest of tool receipts plus later cognition evidence such as verified friction, prediction resolutions, skill retrieval and skill outcomes. A completed pulse does not hide new friction that arrives after consolidation. Duplicate delivery of the same evidence stays idempotent. After a lease receipt is appended, the earliest unexpired lease for that evidence owns the cycle. Backoff and a zero model-call budget remain in force.

## Cognitive Compiler

The existing skill engine already stores typed, bounded investigation strategies: preconditions, primitives, cost profile, validity scope and frozen verification requirements. `composeSkills` combines only proven skills. That is the current compiler surface. A broader compiler that emits executable plans remains unimplemented; skills stay reference-only and cannot grant permission or skip verification.

## Trust boundary

- Runtime skill admission stays fail-closed unless an independent verifier re-observes the investigation.
- Project runtime injects journal-bound pattern and skill verifiers. Pattern proof requires a successful independent investigation receipt bound to the candidate pattern and scope. A failed receipt or journal membership alone cannot mark a pattern `proven_in_scope`.
- Without a workspace or source observer, skill admission still fails closed.
- Skill reuse outcomes bind to the current goal retrieval. An earlier retrieval from another invocation cannot trigger re-verification.
- A later verified reuse keeps an already proven skill. Closure does not overwrite it with an unverified candidate.
- Pulse leases are confirmed after the journal append, so concurrent fences cannot both own the same evidence cycle.
- Frontier calibration is applied once, from raw question values.
- Pulse idle paths return before taking a lease.
- Ordinary chat goals that do not identify an investigation object stay unobserved.
- Friction remains signal, not a work method.
- Skills cannot grant permission, raise budget or change verification rules.
- Live-model autonomy is not claimed from this deterministic proof.
- Production Worker deployment of this candidate is a separate release gate.

## Remaining gaps

- Live Delegated Intelligence measurement stays `not_run` without an isolated project grant.
- Skeptic Ratchet and Product Reality Loop still run on their existing game/product paths; they are not yet the investigation flywheel's promotion gate.
- Mission worker execution still depends on the shared project runtime; ephemeral Worker runtimes without a project stay fail-closed for skill admission.
- Capability Graph still describes composition; it does not invoke the flywheel.
