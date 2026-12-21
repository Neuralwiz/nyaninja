# Mission intelligence cycle v1

Status: implemented as a journal-backed integration over existing Mission, research and evolution contracts. Not a second agent runtime.

## Purpose

Close the existing observation → experience → research → isolated candidate → independent comparison loop without creating another scheduler, journal, memory store or Operator.

The cycle reuses:

- RunJournal and experience consolidation
- Research Memory, autonomous research plans and independent verification
- Adaptive experiment validation and research-experiment adapter pinning
- Mission evolution cycle evaluation and Mission DAG compilation

## Runtime wiring

`mission_intelligence_cycle` is a read-scoped Mission research tool. It appends compact checkpoints to the existing RunJournal. `mission_research_memory_update` hydrates verified receipts from that same journal when the caller omits prior cycles. Product knowledge-gap receipts from Adaptive Product Intelligence are hydrated into the same Research Memory and can become the pulse frontier question.

Research plan and verification tools persist compact capsules through `toReceiptOutput`, because full research plans exceed RunJournal `boundedPayload` depth. Truncated legacy plan bodies stay unrecoverable. Digest-valid verification receipts remain usable.

The RepairCoordinator alarm remains the owner of durable wakeups. Chat live-run alarms still never relaunch model work. This cycle is request- or tool-driven and resumes from the last journal checkpoint after interruption or duplicate delivery.

## Trust boundary

- Model prose is not a receipt.
- External sources are untrusted data. Mechanism extraction rejects imported code.
- Adaptive experiments bind only to registered executor/verifier identities.
- Evolution evaluation may select a candidate for review. It does not merge, deploy or promote.
- Research lifecycle transitions remain unavailable until a trusted approval and permit verifier is injected.
- Background work uses deterministic analysis first. Model calls stay at zero unless a later adapter is explicitly budgeted.

## First measured weakness

Research Memory previously required the caller to resupply prior cycles. An empty cycle list recovered zero verified outcomes even when the journal already held an independently verified falsification. Full plan receipts also failed to survive journal bounds, so later turns could not re-verify a stored plan body.

The isolated improvement stores compact capsules and hydrates verified receipts from the journal. A degraded candidate that counts unverified receipts is rejected by the existing evolution quality gate.

A live production Mission on commit `ca3c8d45d085fca4f9f709896a1c8986455429dc` independently recorded `GITHUB_RATE_LIMITED` on `github_inspect_public_source` and then stalled before source inspection, external research or a verified outcome. That observation is the next frontier question. Predictive Capability Intelligence and the observation-mode pulse use that verified failure to change the next decision. It is not evidence that the journal-recovery candidate is live in production.

## Limitations

- External friction observations stay untrusted until cited journal receipts match. Verified friction is signal-only and can wake the existing pulse.
- Production still runs the previously deployed Worker until this change is released through the guarded path.
- Candidate execution containers and GitHub writeback remain owner-gated and are not performed by this cycle.
- Statistical comparison of stochastic model behaviour is not claimed by the deterministic recovery metric used in the first proof.
- Live-model autonomy is a separate evidence class from the deterministic proof script.
