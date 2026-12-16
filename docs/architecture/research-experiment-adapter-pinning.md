# Research experiment adapter pinning

## What this slice guarantees

The resolver uses the existing `ToolRegistry`; it does not create a second tool registry. A proposal must resolve to an available, read-only adapter and a distinct available, read-only verifier at exact registered versions. Adapter input is validated against the registered input schema before a trusted cost estimator is called.

The binding digest commits to:
- project, Mission, run and attempt identity, generation and authoritative plan digest;
- experiment ID;
- exact adapter and verifier IDs and versions;
- adapter and verifier input-schema digests;
- normalized adapter input and its digest;
- trusted estimated cost and cost-estimator identity/version.

The cost estimator is injected by trusted application code. Model-supplied cost claims are not used. Estimation must be deterministic and side-effect-free so later verification can detect drift.

## Deliberate security boundary

This module only resolves and verifies a proposal binding. It does not execute tools, grant permissions, create or consume owner permits, reserve Mission budget, or mark an experiment completed. Those actions remain in the existing Mission authorization, budget and execution path. A valid binding is not an approval or execution permit.

Before execution, callers must verify this binding again against the current ToolRegistry and Mission fence, reserve estimated cost in the existing Mission budget store, and obtain the existing action-bound owner approval/permit when policy requires it. Dispatch must use the pinned adapter only. A timeout or interrupted run remains unknown until reconciled; it must not be blindly replayed. A separate verifier must evaluate adapter observations before any positive research conclusion is recorded.

## Scope

This is the first adapter-pinning slice for issue #169. It does not claim the full proposal-to-execution lifecycle is complete.
