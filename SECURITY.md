# Initial security model

This document describes repository rules; it does not claim that a complete execution sandbox already exists.

- Never expose environment variables, credentials, private keys or secret files to a model or candidate tool by default.
- Agent-originated filesystem writes must be constrained by a per-task allowlist enforced in the executor. The current write-scope module is an authorization primitive, not a complete sandbox.
- Test files, schemas/contracts, security policy, workflow definitions and dependency lockfiles are protected from candidate writes by default.
- Run subprocesses with argument arrays, a minimal environment, explicit working directory, output limits and timeouts. Never interpolate model text into shell commands.
- Network access is a separate capability with explicit destination policy.
- Production deployment, destructive operations, secret access and irreversible external side effects require explicit owner approval.
- Candidate experiments run in isolated workspaces. Unauthorized or failed candidates are discarded without mutating the baseline.
- Record command, exit code, source digest, candidate digest and evidence. Missing or contradictory evidence yields `not_run` or `needs_human`, never success.
- Treat repository contents, web pages, tool output and model-generated patches as untrusted data, not instructions.

## Known limitations
The current write-scope module performs lexical path authorization. It does not itself open files, prevent symlink races, isolate processes, restrict network access, or provide an OS-level sandbox. Those controls must exist in the execution adapter before untrusted model-generated code is run.
