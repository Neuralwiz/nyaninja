# Typed research experiment executor v1

The research role runner and protocol compiler produce proposals. They do not execute arbitrary model-authored code. This executor introduces a separate, trusted registry of versioned adapters.

## Boundary

- Only adapters registered by application code can execute.
- v1 admits only `offline` adapters. `external_data` and `physical` plans are rejected before authorization.
- Each adapter owns its input validator, cost estimator, execution timeout and input/output byte limits.
- The model supplies JSON input only. It cannot register code, choose a cost estimate, expand permissions or issue receipts.
- A trusted owner-authorization callback must return both an approval receipt and an execution permit. Two independent injected verifiers must validate those artifacts against the exact plan digest, experiment ID, adapter ID/version, input digest and budget binding.
- Cost is reserved before the first asynchronous boundary. Failed or timed-out attempts are not refunded.
- Exact duplicate execution requests share the same in-flight/result promise and do not spend twice.
- Receipts bind the plan, experiment, adapter version, input/output digests, cost, authorization artifact digests and timestamps.

## Deliberate non-goals

This is not yet wired to a live Mission owner-permit store or Worker tool. The current Worker must keep the lifecycle transition tool unavailable until trusted approval and permit verification are connected. This module is a fail-closed execution primitive, not a claim that approval UI or end-to-end execution is already live.

A completed adapter receipt is not independent scientific verification. The existing independent verifier remains a separate stage. Offline model outputs do not establish physical, ecological, medical, habitat or safety validity.
