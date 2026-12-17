# Mission compute/work budget v1

## Purpose

The compute/work ledger is separate from the Mission model-cost ledger. It admits deterministic research/simulation work measured in adapter-defined work units. Work units are not CPU time, wall-clock time, memory, or money.

## Reservation contract

A reservation requires:
- project ID and Mission ID;
- run ID, attempt ID and generation;
- the authoritative plan digest;
- a supported, structurally verified work estimate;
- a caller-generated unique reservation ID.

The ledger binds the reservation to the complete Mission fence, adapter ID, estimate digest and work-unit amount. The key is derived from both project and Mission IDs, so equal Mission IDs in different projects cannot share a budget record.

## Accounting and recovery

- Reservations are transactional and idempotent only for the exact same fence and estimate.
- Reusing a reservation ID with different inputs fails closed.
- Completed and failed work settles against measured/observed actual work units.
- Unknown outcomes charge at least the reserved amount.
- Expired reservations are conservatively settled as unknown at the reserved amount. A crashed worker cannot prove that no work occurred.
- An actual overrun is charged, surfaced explicitly, and can exceed the Mission ceiling; it is never hidden by clamping.
- Settlement is idempotent for the exact same settlement and rejects conflicting settlement attempts.
- Stored counters are checked against reservation records on every read/write path.
- Retained reservation records have a configurable hard cap (default 2,048 per Mission) to prevent unbounded Durable Object growth; the ledger fails closed when the cap is reached.

## Deliberate boundary

This module does not execute experiments, create permits, approve actions, reserve model spend, or infer that a simulation succeeded. A caller must first bind the estimate to the current plan and adapter, reserve this separate work budget, reserve model cost independently when applicable, pass Mission policy/approval checks, and then dispatch through the existing executor. The independent experiment verifier must still assess the result.

The default ceiling is conservative and configurable per deployment. The ledger is a primitive for the existing Mission Core, not a second scheduler or execution platform.
