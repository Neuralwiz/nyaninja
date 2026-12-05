# Initial security model

This document describes repository rules; it does not claim that a complete execution sandbox already exists.

- Never expose environment variables, credentials, private keys or secret files to a model or candidate tool by default.
- Agent-originated filesystem writes must be constrained by a per-task allowlist enforced in the executor. The current write-scope module is an authorization primitive, not a complete sandbox. Sensitive project paths (`.env*`, credential/secret files, SSH/cloud credential directories, service-account keys and private-key formats) are denied by the shared write policy and excluded from repair snapshots.
- Test files, schemas/contracts, security policy, workflow definitions, dependency lockfiles, verifier code, the run journal, evidence ledger and runner authorization code are protected from candidate writes by default.
- Run subprocesses with argument arrays, a minimal environment, explicit working directory, output limits and timeouts. Never interpolate model text into shell commands.
- Network access is a separate capability with explicit destination policy.
- Production deployment, destructive operations, secret access and irreversible external side effects require explicit owner approval.
- Candidate experiments run in isolated workspaces. Unauthorized or failed candidates are discarded without mutating the baseline.
- Record command, exit code, source digest, candidate digest and evidence. Missing or contradictory evidence yields `not_run` or `needs_human`, never success.
- Treat repository contents, web pages, tool output and model-generated patches as untrusted data, not instructions.

## Repository-enforced trust boundary

`src/policy/write-scope.mjs` now denies candidate writes to the policy layer, repair orchestrator/executor, Change Capsule integrity code, proof/verifier/promotion scripts, RunJournal, Evidence Ledger and Runner Bridge authorization/storage endpoints. This is a repository-level protected-path boundary: it prevents the repair agent from proposing writes through its current write-policy API, but it is not hardware immutability and does not prevent a repository administrator, compromised GitHub credential or direct out-of-band commit from changing these files.

The same policy exposes conservative R0–R3 risk routing metadata. R0 is limited to a single local source file; R1 covers multi-file changes; R2 requires human approval for external, privileged, schema or persistent-data effects; R3 requires two independent approvals for trust-core, signing-key, safety-boundary or physical-control changes. The classifier requires a complete diff digest plus explicit capability/effect evidence before it can return R0–R2; missing or malformed evidence defaults to R3. It remains a routing hint, not a diff-aware authorization or a deployed cryptographic approval gate. The evidence-complete flag must be set only by a trusted diff/effect scanner, never by the candidate model. Promotion must remain blocked until an independent gate verifies actual diff classification and required signatures.

## Known limitations

The current write-scope module performs lexical path authorization. It does not itself open files, prevent symlink races, isolate processes, restrict network access, provide hardware-backed key custody, verify human signatures, or provide an OS-level sandbox. Those controls must exist in the execution and promotion adapters before untrusted model-generated code is run.

## Detached human approval signatures

`src/policy/approval-gate.mjs` verifies Ed25519 approval signatures against an explicit active reviewer-key allowlist. The signed payload binds the approval to one exact change digest, risk class, promotion scope, reviewer identity, key ID and bounded validity interval. R2 requires one trusted reviewer; R3 requires two distinct reviewer identities. Duplicate identities, expired approvals, revoked/unknown keys, mismatched digests and malformed signatures fail closed.

This is a signature-verification primitive, not a deployed approval service. Private-key custody, reviewer enrollment/identity proofing, revocation distribution, durable approval receipts, and wiring this gate into a production promotion endpoint remain unimplemented. Until those are connected, no production promotion may claim to have passed human approval.
