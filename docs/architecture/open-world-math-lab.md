# Open-world Math Lab

Math Lab is not a NyaSlot evaluator. The project path is discovered from a content-bound workspace inventory, and the adapter is requested for that project's observed architecture. No engine, language, genre, mechanic, directory or game schema is assumed.

## Execution contract

1. Project Intelligence inspects the exact snapshot and returns its inventory/profile digest.
2. The reasoning layer proposes an adapter contract and adapter source. The source digest must match the exact adapter bytes.
3. The generic contract validator checks the serialized descriptor without importing or executing its code. The simulation protocol requires initialize, advance, observe and reset operations plus a declared deterministic replay capability.
4. A deterministic plan binds the project snapshot, source commit, adapter, evaluator, runner, environment, seed roles and round budget.
5. The adapter and project execute only through the injected isolated runner. There is no host-process fallback. A completed result is accepted only when the runner proves host-hidden execution, read-only workspace, blocked network, withheld credentials, and exact source/adapter/evaluator/runner/environment/plan bindings.
6. Each seed batch contains actual round IDs, state digests, generic numeric metrics and events. Its canonical digest is checked before metric analysis.
7. Findings and round-batch digests are converted to math_lab observations with source, evaluator, plan, commit and workspace revision bindings. They are passed to the existing Repair Evidence Graph and returned in the same repairContext.observations shape consumed by RepairAgent.

The adapter protocol is intentionally semantic and small. It does not prescribe what a game state, turn, frame, physics tick, combat action or economy looks like. The adapter maps those concepts for its project and reports neutral observations. Unsupported capabilities remain explicit.

## Holdout discipline

Baseline and holdout seeds are disjoint. Callers must also provide prior seed values when planning a later repair verification; reused holdout seeds are rejected. A new repair attempt must receive newly generated holdout seeds and a new plan digest. A repair is not validated by replaying the same training sample.

## Trust boundary and current integration status

runProjectMathLab is an orchestration contract, not a sandbox implementation. Production wiring must supply a runner backed by the existing isolated execution fabric and must populate its receipt from independently measured boundary probes. The module refuses to execute when that capability is absent and never treats an adapter declaration as proof of safety or correctness.

A green result means the pinned evaluator accepted the supplied observations; it is not a universal proof that every mechanic is correct. Missing, stale, incomplete or unbound evidence must remain non-passing.
