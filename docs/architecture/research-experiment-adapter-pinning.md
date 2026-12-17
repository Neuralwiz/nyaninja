# Research experiment adapter pinning

## What this slice guarantees

The resolver uses the existing `ToolRegistry`; it does not create a second tool registry. A proposal must resolve to an available, read-only adapter and a distinct available, read-only verifier at exact registered versions. Adapter input is validated against the registered input schema before a trusted cost estimator is called.

The resolver can additionally receive a trusted deterministic work estimator and verifier. When configured, it rejects malformed estimates and binds the complete work estimate plus estimator identity/version into the Mission proposal binding. The estimator is optional at this generic resolver boundary so existing pinned read-only adapters remain compatible; research adapters must configure it to participate in bounded simulation admission.

The binding digest commits to:
- project, Mission, run and attempt identity, generation and authoritative plan digest;
- experiment ID;
- exact adapter and verifier IDs and versions;
- adapter and verifier input-schema digests;
- normalized adapter input and its digest;
- trusted estimated model cost and cost-estimator identity/version;
- when configured, the complete deterministic work estimate and work-estimator identity/version.

Both estimators are injected by trusted application code. Model-supplied cost or work claims are not used. Estimation must be deterministic and side-effect-free so later verification can detect drift. Model cost remains denominated in micro-USD and is the only estimate used by the existing model-cost budget. Work units are a separate dimension-based compute admission estimate; they are not CPU time, elapsed time, memory, or money, and must never be added to or converted into the model-cost ledger. The work estimate digest is content integrity, not a signature, provenance attestation, permission or proof of execution.

## Deliberate security boundary

This module only resolves and verifies a proposal binding. It does not execute tools, grant permissions, create or consume owner permits, reserve Mission budget, or mark an experiment completed. Those actions remain in the existing Mission authorization, budget and execution path. A valid binding is not an approval or execution permit.

Before execution, callers must verify this binding again against the current ToolRegistry and Mission fence, reserve estimated model cost in the existing Mission cost-budget store, enforce work-unit admission in a separate compute/work budget, and obtain the existing action-bound owner approval/permit when policy requires it. Dispatch must use the pinned adapter only. A timeout or interrupted run remains unknown until reconciled; it must not be blindly replayed. A separate verifier must evaluate adapter observations before any positive research conclusion is recorded.

## Scope

This is the first adapter-pinning slice for issue #169. It does not claim the full proposal-to-execution lifecycle is complete.
