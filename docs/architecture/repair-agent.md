# Model-driven source repair agent v1

`runRepairAgent` is the provider-neutral orchestration seam between the existing Operator loop and a model that proposes real source edits.

## Contract

1. Read a bounded, explicitly selected project snapshot and hash every file.
2. Ask the model for falsifiable hypotheses and structured exact-match edits, not shell commands.
3. Require each edit to bind to the exact baseline file SHA and a unique source substring.
4. Enforce the executable write-scope policy before creating a candidate workspace. Tests, policy, schemas, workflows and verifier files remain protected.
5. Create temporary candidate workspaces; never write into the source project during candidate generation.
6. Delegate execution to a separately trusted sandbox executor. The module has no host-execution fallback and refuses to run without that adapter.
7. Accept a candidate only when the executor reports completed, exit code zero, tests passed, and the evaluator digest matches the frozen evaluator contract.
8. Emit a Change Capsule. Selection is explicitly pending review; promotion and rollback remain `not_run` here.

## Trust boundary

The `executor.evaluate` adapter is security-critical. It must enforce filesystem/process/network/resource limits outside the candidate process and return evidence tied to the immutable evaluator digest. A worktree or temporary directory is not a security sandbox. The current repository does not yet include a connected Cloudflare Sandbox Worker or durable job/artifact store, so no production-grade sandbox is claimed.

The model adapter is also not connected to a live provider in this commit. Unit tests use deterministic fake adapters to verify orchestration and fail-closed behavior. This is a working integration contract, not a claim that NyaNinja now independently reasons with a frontier model.
