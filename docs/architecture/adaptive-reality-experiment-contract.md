# Adaptive Reality Experiment Contract

## Purpose

The contract is the boundary between model-generated investigative intent and trusted runtime execution. The model may invent hypotheses, observations, falsifiers and experiment sequences. It may not invent executable capabilities, lower operation risk, grant permissions, or supply executable code.

## Trust model

- Mission Core supplies the exact Mission/run/generation/runtime-session binding, adapter digest and environment digest.
- A trusted runtime adapter supplies the available operation manifest. Each operation carries its capability and risk/approval/side-effect metadata.
- Core validates arguments against the adapter's operation schema before a contract can be accepted.
- The contract is digest-bound to the Mission and runtime binding. Resume must verify the live binding and the current trusted operation manifest again.
- A stale generation, changed adapter, changed environment, missing operation, expired contract or digest mismatch invalidates the plan.
- Approval remains an execution-time policy decision. A plan cannot approve itself.
- The contract is declarative data only: no JavaScript, shell, selectors-as-code, dynamic imports or model-authored tool definitions.

## Contract contents

A proposal contains a hypothesis, objective, observed preconditions, typed steps, observations, expected outcomes, falsifiers, stop conditions, evidence requirements and bounded budgets. IDs and descriptions are open-vocabulary; the execution language is restricted to the operations currently exposed by the trusted adapter.

The first implementation is a pure validator/compiler. It deliberately does not dispatch actions, persist a second plan store, or create a new scheduler. Integration belongs in the existing Mission task/Runner and journal composition after the exact production adapter boundary is identified.

## Evidence semantics

A step's expected outcome is not itself proof. The runtime must produce an observation receipt, bind it to the exact Mission/run/generation/adapter/environment, and send it through the existing independent verifier and Evidence Ledger. A model's interpretation is a hypothesis; only verified evidence can satisfy a requirement. Missing, stale, inconclusive or `not_run` evidence remains non-green.

## Next integration sequence

1. Build proposals from fresh Browser/Game/Runtime observations and the committed owner requirements.
2. Resolve operation IDs only against the trusted adapter manifest; validate each argument with that adapter's schema.
3. Persist the compiled contract digest and binding in the existing Mission journal before execution.
4. Execute one bounded step at a time through the existing policy/permit/tool path; re-check the Mission fence before each side effect.
5. Capture before/after observations and append receipts to the existing journal.
6. Ask an independent verifier to evaluate the falsifiers and expected transitions.
7. Generate a new experiment only from the latest verified observations; never silently rewrite an already committed contract.

## Deliberate non-goals

This is not a general-purpose script runner, a browser-CDP escape hatch, a second agent runtime, an autonomous permission system, or a mechanism to bypass login, MFA, CAPTCHA or owner approval. Human login handoff remains the safe path for credentials and challenge screens.
