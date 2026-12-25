# Capability evolution v1

Status: implemented on the candidate branch. Live Cloudflare Mission, production deploy and paid-model autonomy remain `not_run`.  
Inspected production baseline: `999a26b2dc64fccaaa7a4c4a2b8b10db0c0bddc0`  
Date: 2026-12-25 (Europe/Stockholm)

NyaNinja keeps one Operator, one Mission scheduler, one journal, the existing ToolRegistry, Laboratory, Repair Sandbox and Skill Engine. This slice repairs capability-acquisition integrity and extends that path so a Mission can acquire a previously unavailable executable method and a later Mission can reuse the exact verified package.

## Producer → contract → consumer

| Producer | Contract | Consumer | Integrity rule |
|---|---|---|---|
| Operator `capability_acquire` | `nyaninja/capability-requirement/v1` | Gap classifier | Missing name is not missing functionality |
| ToolRegistry / package store / Skill Engine | reusable, unavailable, incompatible, unauthorized, insufficient, missing | Acquisition | Skills stay reference-only |
| Isolated candidate world | tree digest of actual file bytes | Independent evaluator | Path traversal denied |
| Repair Sandbox or local Bubblewrap runner | `nyaninja/laboratory-candidate-verification/v1` | Admission | Filename hashes and constant environment digests are rejected |
| Verification evidence | executable digest + holdout digest + logs digest | Package admission | Model assertions are not evidence |
| Admitted package | `nyaninja/executable-capability-package/v1` | ToolRegistry projection | Invocation re-checks authority, digest, generation |
| Package identity | project memory + journal | Later runtime rehydrate | Descriptive memory does not store a second executor |
| Skill Engine | `nyaninja/acquired-capability-experience/v1` | Later retrieval | Experience grants no permission |

## Runtime bounds

- Generated JavaScript is never evaluated inside the Worker.
- Isolated scripts run only after a Bubblewrap boundary probe proves host hiding, read-only inputs, denied network and a cleared environment.
- Holdout cases are frozen outside candidate control.
- Revocation is generation-fenced. A stale registry descriptor cannot restore a revoked package.
- Cost units bind to a durable reservation when the caller supplies `reserveBudget`; otherwise the result records `costAuthority: caller_units`.

## Acceptance

Local proof: `test/adaptive-capability.test.mjs`, `test/capability-evolution.test.mjs`, `npm run capability:reuse`.

Not claimed: production deploy, paid-model Mission autonomy, live Repair Sandbox container evaluation.
