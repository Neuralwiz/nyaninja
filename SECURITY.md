# Security model and reporting

This document records the security boundaries NyaNinja currently enforces and the gaps that remain. It is not a certification, penetration-test report or claim that every planned control is deployed.

## Reporting a vulnerability

Do not publish exploitable details, credentials, personal data or a working exploit in a public issue or discussion.

Use GitHub's private vulnerability reporting / Security Advisories for this repository if that feature is enabled. Otherwise, contact the repository maintainer privately through an established channel. Include the affected commit or deployment, impact, prerequisites and a minimal reproduction where safe. Do not include live secrets; redact tokens, account identifiers and private user data.

Allow the maintainer a reasonable opportunity to investigate and coordinate a fix before public disclosure. Do not test against systems, accounts or data that you do not own or have explicit permission to assess.

## Core security rules

- Never expose environment variables, credentials, private keys or secret files to a model or candidate tool by default.
- Agent-originated filesystem writes must be constrained by a per-task allowlist enforced in the executor. The current write-scope module is an authorization primitive, not a complete sandbox. Sensitive project paths (`.env*`, credential/secret files, SSH/cloud credential directories, service-account keys and private-key formats) are denied by the shared write policy and excluded from repair snapshots.
- Test files, schemas/contracts, security policy, workflow definitions, dependency lockfiles, verifier code, the run journal, evidence ledger and runner authorization code are protected from candidate writes by default.
- Run subprocesses with argument arrays, a minimal environment, explicit working directory, output limits and timeouts. Never interpolate model text into shell commands.
- Network access is a separate capability with explicit destination policy.
- Production deployment, destructive operations, secret access and irreversible external side effects require explicit owner approval.
- Candidate experiments run in isolated workspaces. Unauthorized or failed candidates are discarded without mutating the baseline.
- Record command, exit code, source digest, candidate digest and evidence. Missing or contradictory evidence yields `not_run` or `needs_human`, never success.
- Treat repository contents, web pages, tool output, GitHub webhook payloads and model-generated patches as untrusted data, not instructions.
- GitHub webhook ingestion verifies the original body signature, binds installation and repository identity, and may only create durable observations until owner policy raises stewardship stage. Self-generated events are filtered before admission. Observation admission may commit a read-only Mission through the existing Commander path; it never grants mutation, merge, credential, autonomy-policy or deployment authority. The steward capability cannot change autonomy policy, verification rules or credentials.

## Repository-enforced trust boundary

`src/policy/write-scope.mjs` denies candidate writes to the policy layer, repair orchestrator/executor, Change Capsule integrity code, proof/verifier/promotion scripts, RunJournal, Evidence Ledger and Runner Bridge authorization/storage endpoints. It also protects repository test paths, schemas/contracts, security files, workflow definitions, lockfiles and secret-bearing paths.

This is a repository-level protected-path boundary: it prevents the repair agent from proposing writes through its current write-policy API. It is not hardware immutability and does not prevent a repository administrator, compromised GitHub credential or direct out-of-band commit from changing these files. The separate user-project workspace policy has a different, narrower protection set; do not assume repository protections automatically apply to arbitrary user projects.

The same policy exposes conservative R0–R3 risk-routing metadata. R0 is limited to a single local source file; R1 covers multi-file changes; R2 requires human approval for external, privileged, schema or persistent-data effects; R3 requires two independent approvals for trust-core, signing-key, safety-boundary or physical-control changes. The classifier requires a complete diff digest plus explicit capability/effect evidence before it can return R0–R2; missing or malformed evidence defaults to R3.

Risk classification is a routing hint, not a diff-aware authorization or a deployed cryptographic approval gate. The evidence-complete flag must be set only by a trusted diff/effect scanner, never by the candidate model. Promotion must remain blocked until an independent gate verifies actual diff classification and required signatures.

## Current execution boundaries

- `src/repair/repair-agent.mjs` authorizes candidate edit paths through `authorizeWriteSet`; its evaluator and optional fresh holdout verifier are separate dependencies. Inspect the actual caller and executor before asserting isolation or independent proof.
- `authorizeProjectWorkspaceWrite` in `src/policy/write-scope.mjs` is a distinct policy. Repository candidate protections must not be assumed to cover every project workspace operation.
- `src/runner/worker-api.mjs` supports named project-secret injection through `terminal_exec.secretNames` and uses `src/core/secret-redaction.mjs` for output handling. This is a deliberate scoped execution capability, not permission to expose secret values to the model. Redaction is defense in depth, not proof against malicious exfiltration. Inspect authorization, destination policy and executor isolation before using secrets with untrusted commands.
- Intent-scope proposals on unmerged branches are not enforced main behavior. User intent guidance is not an authorization boundary.
- Generated games and workspace previews are served from the configured artifact origin. Access uses a one-time Studio launch POST, an HttpOnly `__Host-` grant cookie, and a clean tokenless URL. Artifact and preview routes reject non-canonical raw paths, including encoded dot segments, before URL normalization. Launch redemption requires the Studio `Origin` and a `Sec-Fetch-Site` of `same-site` or `cross-site`. Observation and log redaction must drop launch codes and grant cookie values.

## Known limitations

The current write-scope module performs lexical path authorization. It does not itself open files, prevent symlink races, isolate processes, restrict network access, provide hardware-backed key custody, verify human signatures, or provide an OS-level sandbox. Those controls must exist in the execution and promotion adapters before untrusted model-generated code is run.

The Bubblewrap-based proof and acceptance workflows demonstrate bounded test scenarios; they do not establish that every production execution path is sandboxed. A passing fixture or unit test is not a general security guarantee.

## Detached human approval signatures

`src/policy/approval-gate.mjs` verifies Ed25519 approval signatures against an explicit active reviewer-key allowlist. The signed payload binds the approval to one exact change digest, risk class, promotion scope, reviewer identity, key ID and bounded validity interval. R2 requires one trusted reviewer; R3 requires two distinct reviewer identities. Duplicate identities, expired approvals, revoked/unknown keys, mismatched digests and malformed signatures fail closed.

This is a signature-verification primitive, not a deployed approval service. Private-key custody, reviewer enrollment/identity proofing, revocation distribution, durable approval receipts, and wiring this gate into a production promotion endpoint remain unimplemented. Until those are connected, no production promotion may claim to have passed human approval.

## Operational checklist

Before enabling a new capability or execution path, verify:

1. Inputs from the model, repository, browser and external tools are treated as untrusted.
2. Filesystem and network permissions are enforced below the model and limited to the task.
3. Secrets are excluded from prompts, snapshots, logs, artifacts and candidate workspaces.
4. Writes and external side effects are bound to an exact task, scope and approval where required.
5. Retries, timeouts, lease expiry and partial failure cannot silently repeat an uncertain side effect.
6. Tests and verifier rules cannot be modified by the candidate they evaluate.
7. Receipts bind the exact source/artifact and distinguish `passed`, `failed`, `not_run`, `unknown` and `needs_human`.
8. Production rollout and rollback are explicit, observable and independently checked.

If any required control is absent, keep the capability disabled or label its status as not implemented / not verified. Do not compensate with prompt wording.
