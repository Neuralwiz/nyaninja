# Capability evolution v1

Status: implemented on `main`. Live Cloudflare Mission, paid-model autonomy and ordinary-chat acceptance remain `not_run`.  
Inspected production baseline before this budget repair: `ea595e9d23202f43a6d9a1d52a6402d53f32d02a`  
Date: 2026-12-26 (Europe/Stockholm)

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
| Reuse selector | `nyaninja/capability-reuse/v1` | Acquisition, package execution, Operator skill retrieval | A verified method is reused only while it remains applicable, valid and not disproven by later evidence |

## Evidence-driven reuse

`src/core/capability-reuse.mjs` decides whether a saved method is worth using. Admission still proves that a package or skill exists. Reuse additionally requires current validity, matching problem properties, and recorded outcomes from the existing journal and prior Mission receipts. When several verified packages match, the selector prefers the method with measured benefit. A later strategy or capability failure, a worsened skill outcome, revocation or an incompatible environment stops reuse. The Operator then continues ordinary acquisition or investigation. Reuse grants no permission and does not skip independent verification.

## Runtime bounds

- Generated JavaScript is never evaluated inside the Worker.
- Isolated scripts run only after a Bubblewrap boundary probe proves host hiding, read-only inputs, denied network and a cleared environment.
- Holdout cases are frozen outside candidate control.
- Revocation is generation-fenced. A stale registry descriptor cannot restore a revoked package.
- Cost units bind to a durable reservation when the caller supplies `reserveBudget`. Otherwise the Operator derives remaining units from this Mission's journals, including prior runs. The bounded evidence window and other Missions' experience receipts are not spending authority. The model cannot raise that remainder. If prior Mission accounting cannot be loaded, synthesis fails closed. Reuse of an already admitted package does not consume synthesis units. A failed synthesis settles its reservation as failed.

## Acceptance

Local proof: `test/adaptive-capability.test.mjs`, `test/capability-evolution.test.mjs`, `test/capability-reuse.test.mjs`, `npm run capability:reuse`. A later Mission must reload the exact admitted package from durable project memory after a simulated restart.

Not claimed: production deploy, paid-model Mission autonomy, live Repair Sandbox container evaluation.
