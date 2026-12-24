# Cognitive Flywheel v1

Status: wiring over the existing Operator, RunJournal, Pattern Engine, Cognitive Skill Engine, Prediction Calibration, Research Frontier, Causal Learning, Evolution Cycle and Intelligence Pulse. Not a second intelligence engine or memory store.

## Closed chain

`prediction → observed investigation outcome → prediction resolution → independent verification → skill crystallization → Project Memory → later Operator retrieval → observed reuse outcome → calibration / re-verification`

A real failure is the literal path miss. Recovery is a different observation class. A degraded strategy that repeats the failed literal read stays unverified and is not admitted. Causal Learning admits the recovery only when discovery and unseen holdout cases agree. Evolution Cycle compares the recovered strategy with the degraded repeat and does not promote repository changes.

Skill use is attributed in stages: retrieved, selected, applied, successful application and measured improvement. Retrieval or prompt injection alone is not application. Application requires the Operator or investigation runtime to use the skill strategy, for example a content search after retrieval. Successful application requires application plus independent verification. A verified effect, stored as the compatibility field `verifiedEffect`, additionally requires a comparable baseline that failed. A missing baseline is not improvement. Flywheel forecasts use resolved journal outcomes after five samples; otherwise they record explicit 0.5 / 0.5 uncertainty. If a skill is retrieved and the run still completes without applying it, that is false attribution and is not counted as improvement. If later application worsens the verified outcome, the skill is marked for re-verification and withheld from retrieval.

## Connection map

| From | To | Runtime effect |
|---|---|---|
| Investigation receipts | Prediction Calibration | Runtime records the forecast before the observation; closure without that forecast leaves calibration `not_run` |
| Resolved prediction / friction / skill outcome | Intelligence Pulse | Evidence digest wakes a new pulse after an earlier completed pulse |
| Pulse | Research Frontier | Calibration samples adjust uncertainty; verified friction and skill re-verification become questions |
| Frontier question | Investigation runtime | Recovery experiment is the selected observation class, not a repeated literal read |
| Matched discovery + holdout | Causal Learning | Lesson admitted only with independent digest attestation |
| Recovered vs degraded scores | Evolution Cycle | Degraded candidate stays ineligible |
| Independently verified recovery | Cognitive Skill Engine | Admission fail-closed without re-observation |
| Proven skill | Project Memory | Same project/tenant restore after restart |
| Restored skill | Operator | Retrieval is journaled as untrusted reference data |
| Retrieved skill | Cognitive Attribution | Selection, application and verified effect stay separate receipts |
| Later worsened outcome | Skill lifecycle | Re-verification only after the skill was applied; reuse limited |
| Project workspace | Investigation observer | Project runtime can re-read workspace files for independent verification |

## Pulse wake

Pulse identity follows an evidence digest of tool receipts plus later cognition evidence such as verified friction, prediction resolutions, skill retrieval and skill outcomes. A completed pulse does not hide new friction that arrives after consolidation. Duplicate delivery of the same evidence stays idempotent. After a lease receipt is appended, the earliest unexpired lease for that evidence owns the cycle. Backoff and a zero model-call budget remain in force.

## Cognitive Compiler

The existing skill engine already stores typed, bounded investigation strategies: preconditions, primitives, cost profile, validity scope and frozen verification requirements. `composeSkills` combines only proven skills. The Capability Graph describes that composition as a reference-only path into the Operator. The graph does not execute skills. A broader compiler that emits executable plans remains unimplemented; skills stay reference-only and cannot grant permission or skip verification.

## Trust boundary

- Runtime skill admission stays fail-closed unless an independent verifier re-observes the investigation.
- Project runtime injects journal-bound pattern and skill verifiers. Pattern proof requires a successful independent investigation receipt bound to the candidate pattern and scope. A failed receipt or journal membership alone cannot mark a pattern `proven_in_scope`.
- Without a workspace or source observer, skill admission still fails closed.
- Skill reuse outcomes bind to the current goal retrieval. An earlier retrieval from another invocation cannot trigger re-verification.
- A later verified reuse keeps an already proven skill. Closure does not overwrite it with an unverified candidate.
- Pulse leases are confirmed after the journal append, so concurrent fences cannot both own the same evidence cycle.
- Frontier calibration is applied once, from raw question values.
- Friction remains signal, not a work method.
- Skills cannot grant permission, raise budget or change verification rules.
- Live-model autonomy is not claimed from this deterministic proof.
- Production deployment and live verification are separate release gates; inspect the exact deployed revision rather than treating this document as a release receipt.

## Implemented safeguards and remaining gaps

The first two bullets describe admission/application safeguards, not missing features. Remaining limitations and measurement prerequisites follow. The source contract does not establish current deployment or successful live reuse.

- Operator `runAgent` binds a finished investigation goal to an investigation result only when a successful current-invocation tool observation identifies the independently located implementation. A file listing, a failed read, a final answer, a guessed path, or a literal miss stays unverified and is not admitted.
- Skill application requires a successful content search after retrieval, or an investigation result that itself records `skillUsed`. A failed search after retrieval is not application.
- Live Delegated Intelligence measurement stays `not_run` without an isolated project grant.
- Skeptic Ratchet and Product Reality Loop still run on their existing game/product paths; they are not yet the investigation flywheel's promotion gate.
- Mission worker execution still depends on the shared project runtime; ephemeral Worker runtimes without a project stay fail-closed for skill admission.
- Capability Graph describes skill retrieval and proven-skill composition; it does not invoke the flywheel or execute a composed strategy.
- The default flywheel crystallizes one investigation-recovery skill. A second independently proven skill can be composed, and that composition stays a reference-only candidate: it grants no permission, is not retrieved as a proven pattern, and is not restored from Project Memory.
- Live same-model measurement with and without verified skills stays `not_run` without an isolated project grant.
