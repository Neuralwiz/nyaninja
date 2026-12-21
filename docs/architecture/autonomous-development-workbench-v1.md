# Autonomous Development Workbench v1

Status: architecture and integration contract. This is a capability inside the existing Mission Core, not a second agent runtime.

## Product objective

An owner should be able to give NyaNinja a development objective and let it work for a bounded, resumable period as a capable human operator would: inspect the ecosystem, research alternatives, clone and compare repositories, create isolated parallel candidates, edit code, run terminal jobs, operate the real browser, diagnose failures, repair, retest, prepare pull requests and continue from durable checkpoints.

The system must distinguish:
- **can inspect**: read-only repository snapshots and source provenance;
- **can execute locally**: terminal commands inside a Mission-bound isolated container;
- **can propose**: candidate diffs, branches and pull requests;
- **can promote**: merge or deploy only through a separate trusted policy and release gate.

Do not describe a capability as available merely because another repository contains a prototype or because the GitHub connector used by ChatGPT can perform that action outside NyaNinja's own runtime.

## Existing ecosystem capabilities worth reusing

### NyaNinja (current host)

- `src/core/agent-loop.mjs`: model-neutral reasoning/tool loop, checkpoints, tool execution, recovery and budget-aware continuation.
- `src/core/mission-task-graph.mjs`, `mission-task-scheduler.mjs`, `mission-task-dispatcher.mjs`: bounded DAGs, task leases, dispatch and settlement.
- `src/core/mission-task-workspace.mjs`: immutable task snapshots, per-task candidate edits, independent review, whole-workspace revision CAS and idempotent integration.
- `src/core/durable-object-project-workspace-store.mjs`: existing project workspace authority and revision history.
- `src/runner/terminal-session.mjs`: persistent shell cwd/environment, detached background jobs, process-group stopping, bounded output and file transfer. Current limits include 900-second command timeout, 300-second job wait, six running jobs, and a four-way cap for read-only diagnostic batches.
- `src/runner/terminal-batch-executor.mjs`: validated shell-free read-only command fan-out with Mission-fence checks.
- `src/adapters/browser/browser-tools.mjs`: real Browser Run tools for observing and acting on the active page, with scoped tabs, policy and receipts.
- `src/core/mission-autonomous-research-tools.mjs` and research verifier/memory: external research and source-backed findings.
- `src/runner/github-repository-provider.mjs`: project-bound GitHub connection, repository grant checks, immutable commit/tree snapshots, blob verification, protected-path exclusions and bounded materialization.
- `src/runner/github-agent-tools.mjs`: exposes GitHub connection check, repository listing, source inspection, snapshot pinning and owner-approved workspace materialization to the same Operator.
- `src/core/self-development-gate.mjs` (PR #223): proposed fail-closed promotion evidence gate. It must pass CI and review before it is treated as integrated.

### Ninja

- `runtime/sandbox/workspace-operator.mjs` and the sandbox workspace contract: container-backed, bounded workspace operations, idempotency records, cancellation and receipts. This is a useful implementation reference for isolated workspace operators.
- `src/coding-agent-loop.mjs`: iterative coding/repair loop with bounded patch attempts, compiler diagnostics, integrity checks, repair gates and explicit verification fed back from trusted receipts.
- `src/parallel-repair-scheduler.mjs`: bounded parallelism and file locks. Reuse the concurrency and lock ideas; do not copy its game/scene-specific policy.
- `src/mirror.mjs`: an evidence-only relay packet with redaction, hop limit and no external-send authority. This is useful for safely relaying observations between operators, not a repository clone or nested runtime.
- `runtime/terminal/README.md` is explicit that Ninja's owner terminal is limited to fixed diagnostics; its sandbox execution path is a separate capability. Do not copy the restricted owner terminal as if it were a general coding shell.

### Planka

- `docs/spec/MIRROR-M0.md` defines the valuable "Planka inside Planka" pattern: a private operator starts a real, SHA-pinned isolated Preview, opens it in the existing Browser Run, submits an explicitly approved prompt into a new test conversation, streams the same Live View, supports human takeover, and records source-bound receipts.
- The Mirror M0 contract requires a durable run object, one browser-control owner at a time, monotonic lease revisions, idempotent start, and no retry after an uncertain Browser Run start or prompt submission.
- PRs #74, #75 and #76 are an older stacked draft sequence (M0a real Browser Run, M0b relay/evidence, proof-first UI). They are not mainline capabilities and must not be blindly merged. Harvest ideas and tests only after rebasing and validating them against current code.
- `scripts/grind.sh` demonstrates testing an exact commit in a clean detached Git worktree and binding a verification note to that SHA.
- `scripts/ko.sh` demonstrates a serialized merge queue: one candidate at a time, rebase on current main, run the exact-commit quality gate, and move main only when the gate passes.
- `scripts/scout/propose.mjs` demonstrates bounded failure-driven repair proposals, protected paths, a separate cost/failure ledger and a rule that the scout proposes but never approves its own changes.

### Serpent

- `src/core/agent-loop.mjs`: the think → typed tool → execute → verify → continue pattern, append-only hash-chained receipts, deterministic truth policy, approvals, per-run call/step/cost limits and stall detection.
- The key reusable property is that tool results and final claims are validated against receipts. Model text is not treated as proof.

## What is actually missing in NyaNinja

1. **Git-capable repository checkout.** Current GitHub provider resolves and verifies commit/tree/blob snapshots. It does not expose a full Git clone with history and refs to the terminal. Archive/snapshot materialization is not equivalent to `git clone`.
2. **Trusted write-back.** `github_writeback_prepare`, `github_writeback_publish` and `github_writeback_verify` create a mission branch and pull request from a saved patch after owner approval. They fail closed without contents write, never update the default branch, and do not merge. A live self-repair pull request is proven only when a write-capable grant, the published commit and independent check evidence all exist.
3. **Workspace groups.** Per-task immutable workspaces exist, but there is not yet a first-class Mission object coordinating multiple competing Git worktrees over one pinned repository generation.
4. **Continuous orchestration.** Durable tasks and recovery exist, but a true 24/7 improvement service needs explicit durable continuation intent, wake-up scheduling, lease renewal, idle recovery, budget rollover and stop controls. A chat request ending must not be the scheduler.
5. **Full Mirror-in-Mirror flow.** Browser Run and website audit exist, but the complete operator → isolated target Preview → target chat → human takeover/return → observed build → candidate repair → same-scenario retest workflow is not yet one end-to-end NyaNinja Mission.
6. **Cross-repository learning.** Repository snapshots, research memory and Mission DNA exist, but a versioned ecosystem knowledge graph must connect source claims, code symbols, tests, commits, issues, experiments and external publications with provenance.

## Target runtime: one parent Mission, bounded child tasks

The parent Self-Development Mission owns:
- goal, scope and allowed repositories;
- pinned base commit for each repository;
- strategy hypotheses and evaluation criteria;
- cost/time/concurrency budget;
- candidate workspace group;
- current active lease and continuation intent;
- all receipts and final decision.

Each child task has one bounded responsibility (map architecture, research one question, implement one hypothesis, run a test suite, operate Browser Run, or review one diff). Child tasks do not spawn their own unrestricted orchestrators. A fixed depth of one parent plus bounded worker tasks avoids recursive agent storms and runaway credit spend.

### First executable contract: Mission Git workspace groups

The pure module `src/core/mission-git-workspace-group.mjs` defines the immutable input contract for a bounded group of candidate Git workspaces. It binds every candidate to the same repository and full commit SHA, a pinned toolchain digest, one parent Mission, a bounded expiry and shared generation budget. Each candidate receives a deterministic workspace key derived from its Mission/group/candidate identity and base SHA.

The contract rejects duplicate candidate/instance identities, parent-instance reuse, unsupported profiles, embedded secret-like fields, permission escalation and invalid budget/expiry values. It also exposes a fail-closed lifecycle transition guard. This is a validation contract only: it does not provision containers, clone repositories, authenticate a lease, persist state, create Git worktrees or grant credentials. A runtime adapter must do those things and persist every transition as a fenced Mission receipt.

The corresponding tests live in `test/mission-git-workspace-group.test.mjs`. The digest detects accidental or unauthorized mutation only when compared with a trusted stored digest; it is not a signature and does not prove who created the manifest.

### Mission-scoped agent identity and assignment

The Mission message channel is backed by the existing append-only Mission event log. A bot registry entry is not, by itself, authority to participate in a Mission.

- Worker identities are derived from the committed, digest-verified Mission plan (task.worker.id and its pinned profile version).
- A worker may send only under a task assigned to that identity. If it has multiple assignments, the caller must bind the message to one exact task.
- Direct recipients must also be assigned to the same Mission and resolve to the pinned profile version. Team inbox access is limited to assigned workers.
- The mission.agent_message_posted reducer independently checks sender/task and recipient assignment. This prevents a caller from bypassing the tool adapter by appending a forged event.
- The Operator remains a distinct owner-facing identity; it is not silently treated as a specialist worker.
- The existing Mission dispatcher starts a separate bounded `runAgent` model loop for each assigned read-only worker task. It now also supports a narrowly scoped coding-worker path for `workspace_apply_edits`: the committed task must declare up to eight `context.workspaceFiles`, the model sees only those pinned snapshot files. If the assigned worker and task both carry `workspace.read`, it can inspect up to four 24,000-character chunks through a read-only snapshot tool; otherwise selected files are supplied inline with a 16,000-character-per-file and 64,000-character total cap. It may propose one edit batch only for those paths. The original shared-project tool executor is never called. The existing task-snapshot adapter validates the proposal; the independent reviewer evaluates its exact candidate digest; and the parent Mission performs revision-CAS integration. A write worker cannot write arbitrary files, use a shared workspace, self-review, merge, or deploy. Read tasks retain their exact-argument tool contract. Both paths use the same parent Mission journal, scheduler leases, run fence, cancellation and verification. Each loop receives one registered read-only task tool, must call it once with the exact committed task arguments, and has a short step/call/time budget. When the durable Mission event adapter is available, the worker also receives a typed, fenced `mission_agent_message` channel for one-shot inbox reads and messages to other workers assigned to that Mission; its sender identity and task binding are supplied by trusted runtime code. Model/tool/message receipts remain in the parent Mission evidence path. The worker cannot choose task tools, arguments, permissions or task scope. Write tasks continue through the existing isolated task-workspace or Runner path; they are not yet general-purpose independent coding-agent sessions. The scheduler still owns task leases, cancellation, budget and independent verification. Continuous inbox polling and delegated task creation are not enabled.

## Workspace group

For each repository and base SHA:
1. Fetch and verify the repository grant and exact base ref.
2. Materialize a full Git-capable checkout in a Mission-owned isolated container. Credentials are supplied only by a trusted credential broker; they never enter model context, shell history, candidate environment or receipts.
3. Create one baseline worktree and N candidate worktrees from the same commit.
4. Give each candidate a separate branch, worktree path, task identity, budget and file/process limits.
5. Allow parallel read/research/build/test work. Use per-worktree locks and serialize conflicting writes.
6. Compare candidates against the same baseline and same test scenarios.
7. Select one candidate using predeclared acceptance criteria; preserve losing candidates and reasons.
8. Rebase the selected candidate on the latest authorized base in a fresh worktree, rerun affected checks and review, then create a PR.

Never merge competing candidates directly into each other. Do not silently change a candidate's base commit. A moved base makes the candidate stale and requires a new attempt or an explicitly recorded rebase.

### GitHub write-back broker

Add a separate trusted adapter, not model-authored arbitrary GitHub HTTP:
- Resolve the project-bound account and exact repository installation grant.
- Verify repository write permission and configured GitHub App permissions before any mutation.
- Accept only a Mission-owned candidate identity, pinned base SHA, validated changed-file manifest and digest-bound reviewer receipt.
- Create a unique Mission/attempt branch from the pinned base; reject default-branch targets.
- Create blobs/tree/commit from bounded validated text changes, or push a Git commit from a brokered Git transport.
- Re-read the ref and verify the resulting commit/tree and changed paths.
- Open a PR containing the baseline SHA, candidate SHA, change digest, requirements, source provenance and verification receipts.
- Stop on permission changes, base drift, branch collisions, stale Mission fences or unknown API outcomes. Never blindly retry a non-idempotent write.
- Merge and deployment are separate actions with separate authorization and policy checks.

The write broker must be tested against a mock GitHub API and a dedicated throwaway repository before it is enabled on valuable repositories.

## Mirror-in-Mirror as an actual development test

Use Planka M0 as the reference workflow, but implement it in NyaNinja's existing Mission and Browser Run:
1. Create a separate preview deployment from a pinned candidate SHA, with isolated storage, auth namespace, secrets and origin.
2. Verify the preview's reported source SHA through a trusted version endpoint.
3. Attach one existing Browser Run session to the Mission.
4. Observe the app before acting; start a fresh test conversation only.
5. Submit only the Mission-approved test prompt, once. Unknown send outcome is terminal/unknown; never duplicate the prompt.
6. Stream the same session to the user. Human takeover atomically changes control ownership and invalidates the agent's old lease. Returning control requires a fresh observation.
7. Capture browser observations, screenshots, console/network failures and app-reported version as evidence.
8. Convert a confirmed failure into a reproducible test case, implement a candidate repair in a new worktree and rerun the same scenario against the new preview.
9. Compare before/after behavior and attach the complete proof to the candidate PR.

A target app may be NyaNinja itself, Planka, Ninja or another explicitly granted repository. Never point a self-test at production by default.

## 24/7 operating model

Continuous operation is a deployment feature, not a long model call. It needs a durable scheduler that wakes the parent Mission, renews leases, starts bounded tasks and persists continuation intent before yielding.

Owner-controlled operating modes:
- **Observe:** inventory, research, report; no code mutation.
- **Propose:** create candidate plans and diffs; no remote writes.
- **Develop:** isolated workspace writes and tests; no merge or deploy.
- **Promote:** PR creation and optional merge/deploy, each requiring the configured approval path.

Required controls:
- Daily and per-Mission xAI spend caps; unknown cost counts conservatively against the budget.
- Separate compute/runtime budget, wall-clock ceiling and maximum concurrent workers.
- Maximum child-task count, maximum parallel worktrees, maximum repair attempts per failure signature and maximum retry/backoff.
- Quiet hours, pause/resume/stop, emergency kill switch and owner notifications.
- Circuit breakers for repeated failures, no-progress loops, repeated hypotheses, unstable dependencies, rate limits and provider outages.
- A heartbeat and durable checkpoint before every sleep/yield; expired leases become unknown until reconciled.
- Daily digest: work attempted, verified improvements, rejected hypotheses, spend, blockers and next best action.
- No access to personal accounts, email or external systems merely because a repository token exists.

XAI credits alone do not provide continuous execution. The system also needs configured API credentials, provider rate-limit headroom, Cloudflare compute capacity, durable scheduling, storage, network egress policy and an owner-set budget. The loop must stop cleanly when any required resource is unavailable.

## Improvement selection and anti-regression

Every candidate is evaluated against a pinned baseline:
- required unit/integration suites;
- security and permission-boundary tests;
- browser flows on desktop and mobile where affected;
- performance and resource measurements where relevant;
- same-scenario regression replay;
- independent diff review;
- requirement-to-proof coverage.

A candidate can be:
- `approved_for_pr`;
- `blocked` (missing or unknown evidence);
- `rejected` (failed check or reviewer rejection);
- `stale` (base/workspace fence changed);
- `inconclusive` (measurement or provider outcome unknown).

Passing a promotion gate authorizes only the next explicitly configured step. It does not itself merge or deploy.

## Delivery sequence

1. **Complete current safety gate:** validate PR #223 on its exact head, fix all CI/Studio/browser findings, then integrate only after review.
2. **Mission workspace group:** add a durable parent-owned group with pinned base, candidate IDs, worktree paths, branch identities, leases, budgets and cleanup receipts. Start with two candidate worktrees.
3. **Git-capable checkout broker:** preserve Git history and refs without exposing tokens to the container; validate clone/fetch/diff/status in a throwaway repo.
4. **Git write-back broker:** candidate branch and PR only; no direct main writes. Test permissions, CAS/base drift, idempotency, unknown outcomes and rollback.
5. **Self-test Preview adapter:** SHA-pinned preview + existing Browser Run + same-session takeover and evidence receipts.
6. **Research/knowledge graph:** bind internal repository facts and external claims to immutable source identities and versioned lessons.
7. **Durable 24/7 scheduler:** continuation intent, alarms/wakeups, cost controls, daily report, pause/stop and circuit breakers.
8. **Expand from NyaNinja to approved Ninja/Planka/Serpent repositories** only after the NyaNinja self-development path is proven end-to-end.

## Non-goals and hard boundaries

- No unbounded recursive agents or self-spawning worker trees.
- No direct production self-modification.
- No default-branch pushes from the agent.
- No credential in model prompts, shell commands, process output, browser pages or journal.
- No test execution of untrusted repository code before sandbox/policy approval.
- No automatic merge/deploy from a green unit-test result alone.
- No claim of 24/7 capability until durable wakeups and stop/recovery behavior are demonstrated in production.
- No claim of self-improvement when the system has only generated a plan or patch.


## Implementation contracts verified against current main

A second source inspection confirms that several foundations are stronger than a high-level inventory suggests. Preserve and compose them; do not replace them with a new subsystem.

### Existing workspace writer enforcement

- `src/core/mission-task-workspace.mjs` already captures immutable task snapshots bound to `missionId`, `taskId`, `planDigest`, workspace revision and manifest digest.
- `integrateMissionTaskWorkspaceResult` validates every changed path against the pinned file SHA, obtains an independent review for the exact candidate digest and applies the complete edit set with whole-workspace revision CAS.
- Disjoint parallel task edits can rebase safely when touched paths are unchanged. Overlapping/stale edits are rejected. Integration is idempotent and can be fenced by the active Mission lease.
- The Mission dispatcher already prevents registered `workspace.write` / `workspace.delete` tools from falling back to ordinary shared-workspace execution. It requires the isolated execution adapter and trusted review/integration path.
- The built-in isolated `workspace_apply_edits` path is deliberately narrow. Other writers, including arbitrary terminal writes, must not be routed through the original shared Durable Object tool closure.
- The task-workspace architecture document explicitly says that not every deployed Worker has a configured production `executeWorkspaceTask` materializer. The runtime must continue to fail closed when it is absent.

**Implication:** a parallel Git worktree group should be an adapter over the existing Mission task-workspace boundary, not a second project workspace store. The Git worktree is the task's private writable materialization; its final diff must return through the existing review + CAS boundary or a separately approved GitHub candidate/PR boundary.

### Terminal boundary

- `src/runner/terminal-session.mjs` validates the terminal cwd under `/workspace`, has persistent session cwd/environment and bounded detached jobs.
- The read-only terminal batch validator explicitly permits only read operations for Git (`status`, `diff`, `log`, `branch`, `rev-parse`, `ls-files`, `remote`, `tag`). It is not a Git mutation API.
- General terminal execution happens through the isolated execution agent/container path. Git clone, checkout, worktree, commit and push must be authorized by a dedicated trusted operation profile and run inside a Mission-bound isolated checkout, not smuggled through the read-only batch tool.

### GitHub provider boundary

- `src/runner/github-repository-provider.mjs` verifies GitHub account identity and installation grants, resolves refs to immutable commit/tree identities, excludes protected paths, validates complete bounded manifests, and verifies each Git blob before materialization.
- `src/runner/github-agent-tools.mjs` exposes connection check, repository listing, source inspection, snapshot listing/pinning and owner-approved workspace materialization.
- The provider's public surface currently includes connection verification, repository listing, snapshot creation, snapshot file reads and snapshot materialization. It does not expose a clone, branch, commit, push, PR or merge operation.

**Implication:** build a separate write-back broker with narrow typed operations and project-vault credential resolution. Do not add a generic arbitrary GitHub HTTP tool or pass the OAuth token into model-visible terminal environment variables.

### Existing task graph and limits

- `src/core/mission-task-graph.mjs` bounds one compiled plan to at most 24 tasks and parallelism of at most 4.
- `src/core/mission-task-scheduler.mjs` owns leases, task settlement, verification and explicit `unknown` outcomes. The run loop currently has a bounded maximum runtime (up to one hour), and task timeouts are bounded (up to 15 minutes).
- This is appropriate for a bounded Mission execution, but not itself a 24/7 service. Continuous operation must checkpoint the parent intent and let a durable scheduler wake a new bounded run; it must not increase a single run to an unbounded duration.

**Implication:** parent Mission = durable objective and continuation intent; each wake = a bounded scheduler run; workers = ordinary bounded DAG tasks. Keep the existing graph limits and create another run generation when the parent wakes again.

## Proposed first executable slice

Implement the first end-to-end vertical slice before adding broad autonomy:

1. Create a Mission-owned Git checkout descriptor from a verified GitHub snapshot: repository ID, exact commit SHA, tree SHA, manifest digest, Mission ID, task ID, plan digest and a unique workspace generation.
2. Materialize a Git-capable checkout in the isolated container using a brokered short-lived credential or a trusted server-side fetch bridge. Verify `git rev-parse HEAD` equals the pinned commit and verify the checked-out tree against the source manifest before permitting writes.
3. Create exactly two candidate worktrees from that same pinned commit. Both get separate branch names, task leases, budgets and output directories. No shared writable path.
4. Execute one harmless, deterministic development task in both worktrees (for example, two alternative implementations of a small isolated helper), then run the same test command and compare normalized diffs and resource use.
5. Produce a candidate receipt that binds the base SHA, candidate SHA, diff digest, command identities, exit codes, test evidence, workspace generation and Mission fence.
6. Have an independent reviewer inspect the exact candidate diff and test receipts. If any evidence is missing, stale or unknown, no candidate advances.
7. For the selected candidate, create a PR-only branch through the GitHub write broker. Re-read the base ref immediately before branch creation and stop on base drift. Verify the resulting branch commit and PR head SHA after creation.
8. Keep merge and deploy disabled in this first slice. Prove clone → two worktrees → execute → test → compare → review → PR before adding merge authority.

Acceptance criteria for this slice:
- A test fixture proves both worktrees start at exactly the same base commit and cannot write into each other's directories.
- A simulated worker crash leaves a durable task outcome and does not replay a possibly completed external write.
- A base-ref movement makes the candidate stale; it is never silently rebased.
- Credential scanning proves no token appears in environment dumps, shell history, logs, receipts or model-visible outputs.
- A repeated start request is idempotent and returns the same workspace generation.
- A failed or inconclusive test cannot produce a PR-ready receipt.
- The entire flow is observable in the existing Mission journal and chat activity stream; no parallel UI or journal.

## RepairLoop integration: the improvement engine

RepairLoop is not a second agent runtime and must not be reduced to a one-shot patch generator. NyaNinja already has a substantial repair stack. The Self-Development Mission should orchestrate these existing capabilities through the Mission task graph and workspace boundary, then add only the missing adapters.

### Existing repair capabilities to compose

The current repair implementation includes:

- `src/repair/repair-agent.mjs`: bounded project inspection and candidate generation, write-scope authorization, exact baseline file hashes, bounded edit sets, candidate evaluation, candidate selection, Change Capsules and Repair Episodes.
- `src/repair/failure-intelligence.mjs`: deterministic, versioned failure fingerprints and evidence-backed, explicitly unconfirmed hypotheses. It proposes falsifiable next diagnostics; it does not declare a root cause or invent confidence.
- `src/repair/diagnostic-executor.mjs`, sandbox executors and evaluator registry: controlled execution against a pinned evaluator, with execution status, artifact/log digests and sandbox evidence.
- `src/repair/repair-integrity-guard.mjs`: conservative static checks for risky patch patterns, weakened assertions, skipped tests, swallowed errors, forced successful exits and excessive patch size. This is a preflight guard, not a semantic verifier.
- `src/repair/candidate-selector.mjs`: rejects candidates with incomplete, failed or untrusted evidence; rechecks the evaluator digest; ranks only eligible candidates using evidence and measured change-surface facts, not model-authored scores.
- `src/repair/evidence-graph.mjs`, `change-capsule.mjs` and `repair-episode.mjs`: connect baseline, hypotheses, candidate patches, evaluator, decision, promotion/rollback and learning into digest-bound evidence.
- `src/core/progress-ledger.mjs`: distinguishes new evidence and resolved/shifted failures from repeated activity. Repair retries already classify progress and can stop on repeated stagnation.
- `src/core/repair-verification-orchestrator.mjs` and `src/runner/repair-coordinator.mjs`: provide verification orchestration and project-scoped Durable Object coordination/journal RPC. Their deployed wiring and end-to-end production behavior must still be verified independently.
- `src/repair/closed-loop.mjs` and `scripts/run-closed-repair-loop.mjs`: deterministic acceptance harness proving competing candidate evaluation, verifier-tamper rejection, digest-bound selection, temporary promotion and exact rollback. This harness is proof of plumbing, not a production autonomous repair service.

Do not fork these into parallel Mission-specific implementations. Reuse their schemas and deterministic policy functions, and adapt their execution/materialization boundaries where required.

### One shared lifecycle

A Mission repair or improvement task should move through these explicit states:

1. **Observe** — capture the exact repository/base commit, workspace revision, failure or requested outcome, relevant browser/terminal/build receipts and allowed write scope.
2. **Reproduce** — run the pinned baseline diagnostic with the trusted evaluator. If it cannot be reproduced or the result is unknown, record that and do not pretend a repair is proven.
3. **Diagnose** — compute Failure Intelligence from normalized evidence. Store competing hypotheses with supporting signals, a predicted observation and a falsification condition. Keep hypotheses unconfirmed until tested.
4. **Plan experiments** — choose a bounded set of distinct interventions. Start with a small portfolio (normally two candidates, hard maximum six as enforced by the existing repair agent); keep evaluator, baseline and test scenario fixed so results are comparable.
5. **Build in isolation** — materialize each candidate from the same pinned Mission task snapshot or Git base. Enforce protected/sensitive paths, per-candidate write scope, exact expected file hashes, file locks and independent workspace directories. No candidate can edit another candidate or the evaluator.
6. **Preflight** — run the repair integrity guard and reject a patch that weakens tests, suppresses checks, exceeds policy or changes protected files. Static approval never substitutes for execution.
7. **Evaluate** — run candidates through the trusted sandbox/evaluator, including required project tests, fresh holdouts and boundary probes where applicable. Bind every result to candidate digest, baseline, evaluator digest, workspace revision and Mission fence.
8. **Select or learn** — let the deterministic selector rank only candidates with complete passing evidence. Preserve rejected candidates and reasons. If none qualify, run the baseline differential diagnostic where safe, update Failure Intelligence and feed the result to the next bounded proposal as untrusted context.
9. **Review and integrate** — obtain independent review of the exact diff. Return the complete edit set through `integrateMissionTaskWorkspaceResult` and its whole-workspace CAS, or through the separately approved GitHub candidate/PR broker. Never promote by copying files into a shared live workspace.
10. **Retest and close** — rerun the original failing scenario plus relevant regression suites against the integrated candidate. Record promotion and rollback as separate receipts; default both to `not_run` until the corresponding action actually occurs.

### RepairLoop as a first-class Mission task type

Add a typed Mission task contract such as `repair.investigate`, `repair.propose`, `repair.evaluate`, `repair.review` and `repair.integrate`. These are bounded task capabilities, not free-form shell aliases. They should call the existing repair modules through a Mission adapter and emit ordinary Mission receipts into the same journal and chat activity stream.

The adapter must:
- pass the pinned Mission identity, task identity, plan digest, base SHA, workspace revision and lease fence into every repair operation;
- map Repair Episode and Change Capsule digests to Mission evidence references without copying raw source or secrets into the journal;
- persist retry counters, candidate identities, failure fingerprints, evaluator identity and continuation intent so a resumed Mission does not restart completed work;
- use existing per-task workspaces and CAS integration rather than the repair agent's temporary promotion target for real project changes;
- serialize conflicting writes with workspace/file locks while allowing bounded independent candidate evaluation;
- treat worker crash or uncertain external side effects as `unknown`, reconcile before retry, and never replay a potentially completed write;
- stop on repeated fingerprints, no-progress transitions, budget exhaustion, lease loss, evaluator drift, stale base or missing sandbox guarantees.

### Broaden repair beyond source-code test failures

The same lifecycle should accept evidence from existing NyaNinja subsystems:
- **Browser/UI repair:** console/network errors, failed interaction assertions, screenshots and reproducible Browser Run steps become a failure case; repair is retested in an isolated SHA-pinned Preview using the same scenario.
- **Build/runtime repair:** compiler diagnostics, Worker bundle errors, health/version observations and bounded terminal receipts become evaluator inputs.
- **Agent/tool repair:** repeated tool failures, permission denials, schema mismatches, timeout/unknown outcomes and idempotency conflicts become typed failure families, not vague chat summaries.
- **Research/architecture improvement:** a hypothesis can be tested as competing code candidates against fixed acceptance criteria, even when there was no initial failing test. The baseline and regression suite remain mandatory so a "new feature" cannot win by breaking existing behavior.

### Non-negotiable evidence and autonomy rules

- A model proposal, generated patch, green-looking log line or successful command text is not proof.
- `unknown`, `not_run`, timeout, missing evaluator evidence, stale workspace or incomplete holdout evidence never pass.
- The evaluator and its expected digest are outside candidate write scope. Candidate code cannot edit tests/evaluators to manufacture a pass.
- Candidate IDs and model-authored scores do not influence eligibility or ranking.
- A first failed attempt is not automatically progress. Retry only when the evidence supports a meaningfully different experiment; repeated stagnation triggers a circuit breaker.
- The repair loop may prepare a PR only after independent review and the Self-Development evidence gate. Merge and deploy remain separate, explicitly authorized release actions.
- The existing local closed-loop harness is an acceptance fixture; production readiness additionally requires a hardened isolated runner, Mission-bound workspace adapter, durable coordinator wiring, credential broker and real-project end-to-end proof.

### Implementation order

1. Add contract tests for the Mission-to-Repair adapter: exact base/evaluator/workspace binding, lease fencing, idempotent resume and unknown-outcome reconciliation.
2. Adapt one deterministic source repair end-to-end through a Mission task workspace, retaining Change Capsule, Repair Episode and progress-ledger evidence.
3. Add two competing candidates from one pinned Git base and prove isolation, lock behavior, identical evaluator inputs and deterministic selection.
4. Connect Browser Run diagnostics to the same Repair Episode schema and retest a repaired candidate on an isolated preview.
5. Route approved candidate output to the PR-only write-back broker and Self-Development gate. Keep merge/deploy disabled until a separate release workflow is proven.


## World Lab: game worlds and simulations as parallel verification environments

Game creation and simulation are not a separate product lane. They are additional experiment and verification adapters owned by the same parent Mission, using the existing task graph, RepairLoop, evidence graph, workspace isolation and chat journal.

### What the World Lab is for

A Mission may create or load a bounded interactive world to test a claim that ordinary unit tests or a static browser screenshot cannot establish. Examples include game mechanics (collision, navigation, combat balance, inventory, economy, progression and save/load), UI and interaction (onboarding, menus, input handling, mobile layout and recovery), agent behavior (goal completion, constraint following and recovery), system simulations (queues, resource allocation, scheduling and congestion), and product experiments comparing implementations under the same world and scenario.

The World Lab can generate a small playable game, synthetic world, physics/logic sandbox or deterministic simulation. It must not silently substitute a genre template or claim a generated world represents reality without a stated model and validation boundary.

### One Mission, several evidence lanes

The parent Mission owns one requirement set and fans out bounded tasks through the existing graph:

1. Code lane — unit, integration, security, static and performance checks.
2. Browser lane — real UI behavior in a SHA-pinned Preview through the existing Browser Run.
3. World lane — generated or loaded game/simulation, scenario execution, event traces and measured outcomes.
4. Research lane — external sources, standards, empirical data and model assumptions used to justify the scenario.
5. Skeptic lane — independent attempts to falsify the result, vary assumptions and find counterexamples.

Each lane writes evidence references into the same Mission journal and requirement-to-proof ledger. The chat shows one coherent Mission timeline with the active experiment, candidate, world/preview identity, latest observations, blockers and next action. Do not create a second chat, separate agent runtime or unrelated world dashboard.

### World and scenario identity

Every run must have a versioned, immutable scenario manifest containing at least:

- Mission ID, task ID, candidate ID and exact candidate/base SHA or content digest;
- world build digest, engine/runtime version and adapter version;
- scenario schema/version, initial-state digest and deterministic random seed;
- time-step, tick/frame limits, simulation speed and resource ceilings;
- input/action script digest, environment parameters and external data snapshot references;
- expected invariants, measured metrics, pass/fail thresholds and known model limitations;
- evaluator identity/digest and the Mission lease/workspace fence.

The same manifest must be replayable. If the engine is nondeterministic, record the nondeterminism source and use bounded repeated trials with a declared statistical method; never pretend a single run is reproducible. A candidate or scenario change creates a new identity rather than mutating old evidence.

### Execution and verification protocol

1. Pin the baseline and capture baseline behavior before changing code.
2. Define requirements as observable invariants and measurable outcomes before generating the world.
3. Generate or load the smallest world that can discriminate between competing hypotheses. Keep world generation separate from candidate write scope.
4. Run baseline and candidate under identical scenario manifests, seeds, initial states, action sequences and resource limits.
5. Capture structured telemetry: state transitions, event log, terminal state, objective completion, collisions/failures, resource usage, screenshots/video where useful, and artifact digests.
6. Run adversarial/holdout scenarios chosen independently of the candidate builder. Include boundary values, perturbations, alternate seeds and recovery paths where relevant.
7. Compare candidate results against the baseline and predeclared acceptance criteria. Preserve negative results and failed runs.
8. Send confirmed failures into Failure Intelligence and the existing RepairLoop. A repair creates a new candidate; it must rerun the original failing scenario plus relevant holdouts, not merely the newly added test.
9. Obtain independent review of the exact candidate, world, scenario and evaluator digests before any PR-ready decision.

A green simulation means only that the candidate passed that specific model and scenario. It does not prove real-world correctness. For claims about the physical, legal, medical, financial or social world, require external evidence and an explicit model-validity assessment; simulation is supporting evidence, not a substitute for empirical validation or professional judgment.

### World Lab adapters and game creation

Keep engine-specific behavior behind typed adapters rather than hardcoding one game genre or engine into Mission planning. An adapter may expose capabilities to create/import a world and report its immutable build identity; start/stop/reset a scenario; set seed and initial state; apply a bounded action sequence or controlled agent policy; advance simulation and read structured state; capture telemetry and artifacts; and replay a scenario and compare normalized outcomes.

Game asset generation, editing and animation-sequence tools may provide assets to a world build, but asset generation is not gameplay verification. The build adapter must report which assets were included and their digests. The world runner must be isolated, resource-bounded and unable to access Mission secrets or modify the evaluator. Untrusted project code and generated scripts must execute only after sandbox policy approval.

The first useful vertical slice should be intentionally small: generate a deterministic top-down test arena or similarly simple world, define a measurable navigation/interaction objective, run two competing candidate implementations against the same seed and action script, capture event traces, inject one known failure, and prove that RepairLoop can diagnose, repair and replay the exact failing scenario. Do not start by building a general-purpose game engine.

### Mirror-in-Mirror: nested observation, not recursive autonomy

Extend Planka's Mirror M0 pattern by allowing a Mission-owned test operator to inspect the candidate app from inside its isolated Preview while the owner watches and can take over:

- Outer Mirror: the NyaNinja parent Mission owns the candidate SHA, isolated Preview, Browser Run session, budgets and control lease.
- Inner Mirror: a fresh test conversation/operator inside the Preview performs only the approved scenario, observes the target app and streams the same Live View.
- World Mirror: when the target is a game or simulation, the inner operator may observe and interact with the running world through the World Lab adapter. It receives only the scenario contract and scoped actions, not repository credentials or write authority.
- Return path: observations, failures and artifacts are relayed as redacted, source-bound evidence packets into the parent Mission. The parent RepairLoop may then create a new isolated code candidate and a new Preview/world run.

Every layer has a distinct identity and capability scope. There is one browser-control owner per session, monotonic lease revisions, idempotent starts and explicit human takeover. Returning control requires a fresh observation. A timeout or uncertain prompt submission is recorded as unknown and is reconciled; it is never blindly resubmitted. Inner operators cannot spawn more operators, create worktrees, approve their own findings, alter evaluators or promote candidates. Nesting depth is fixed and bounded.

The same scenario should be replayed after a repair against a newly pinned Preview and, where applicable, the same world build/scenario manifest. Compare before/after receipts rather than relying on a chat summary or visual impression.

### Acceptance criteria for the first World Lab integration

- World creation, execution and replay appear as ordinary typed Mission tasks and receipts in the existing chat/journal.
- Scenario manifests are immutable and bind candidate, world, engine, seed, actions, evaluator and lease identity.
- Two candidates receive identical scenario inputs and cannot write to each other's workspaces or the evaluator.
- Replaying a deterministic scenario produces the same normalized result; nondeterministic runs disclose variance and trial count.
- A deliberately injected failure is detected, fingerprinted, repaired through the existing RepairLoop and verified by replaying the original scenario.
- A holdout/adversarial scenario can reject a candidate that only overfits the primary scenario.
- A stale candidate, changed world digest, evaluator drift, missing telemetry or unknown run cannot pass the evidence gate.
- Browser Mirror and World Mirror share the Mission identity and control/evidence model; no duplicate chat, recursive agent tree or production self-test.
- The evidence ledger labels simulation results as model-scoped and does not upgrade them into claims about real-world truth.
- Merge and deploy remain disabled in this first slice.

### Delivery order

1. Add a Mission World Scenario contract and deterministic fixture tests; do not introduce a new runtime or storage authority.
2. Add one adapter over the existing isolated task execution boundary and journal, initially supporting create/reset/step/observe/replay.
3. Prove the two-candidate same-seed experiment and failure-to-RepairLoop-to-same-scenario-retest path.
4. Attach the World Lab to the existing Browser Run Mirror so a single Mission can test code, UI and interactive world behavior.
5. Add external-data and model-validity receipts for simulations that make claims beyond the software itself.
6. Only then add more engines, richer worlds, longer-running simulations and scheduled background experiment campaigns.


### Existing game/reality stack to reuse before adding World Lab code

A source inspection of current main shows that NyaNinja already has a meaningful game-verification system. World Lab must compose it rather than invent a competing playtester:

- src/adapters/game/artifact-playtest.mjs builds bounded, typed playtest programs for the exact build artifact, drives real Browser Run/CDP keyboard and mouse input, captures in-game state snapshots and frames, and validates scenario operations.
- src/core/game-claim-ledger.mjs derives feature claims deterministically from the owner's request and project facts. Each claim maps to a fixed scenario and ends in proven, failed, not_implemented or not_run. A model cannot add or drop claims, and the final answer may call a feature working only when the ledger proves it.
- src/core/game-runtime-kit.mjs installs NyaKit into generated games: seeded random generation, sprite processing, animation/effects/audio and telemetry about what was actually rendered. This makes asset and animation claims testable rather than trusting a prompt or asset filename.
- src/reality/game-skeptic-ratchet-bridge.mjs accepts source/artifact-bound good, exploit and fresh-exploit corpora, runs an isolated skeptic ratchet, and emits an evidence-bound result eligible for separate review. Missing execution remains not_run.
- scripts/run-browser-game-proof.mjs already demonstrates a real Chromium game proof with deterministic game state, runtime capture, Engine Xray collision observations, image artifacts, evidence packets, Mission identity and skeptic-ratchet integration.
- scripts/run-moments-proof.mjs demonstrates real CDP-driven game moment testing and negative controls; it checks that known broken variants are rejected.
- The Reality runtime capture buffer, evidence packet and evidence ledger already provide a place to preserve time-linked frames, telemetry and digest-verified artifacts.

**Integration rule:** the first World Lab slice should adapt these existing contracts into Mission task types and the shared evidence graph. Do not duplicate claim extraction, invent a second game telemetry schema, replace the skeptic ratchet, or treat screenshots as sufficient proof. Extend only where the current stack lacks a versioned scenario manifest, common candidate/base binding, same-seed multi-candidate comparison or Mission-level replay orchestration. Keep all existing genre/claim policy derived from the user's request and project facts, never a hardcoded fallback game.


### First World Scenario contract: scope hardening

The initial executable contract now also enforces that a multi-candidate comparison shares one parent Mission, exact base commit and identical lease fence, in addition to the same experiment digest. This prevents a comparison from silently mixing candidates from different source baselines or Mission ownership epochs. The focused tests cover canonical digest verification, tamper detection, same-seed comparability, cross-base/cross-lease rejection, candidate/evaluator identity mismatch, missing telemetry and explicit not_run/unknown outcomes.

The scenario contract creates a structured receipt; it is not itself a runtime attestation. The future trusted World adapter must supply evidence digests from the actual isolated execution and the Mission evidence verifier must validate their provenance. A model-generated receipt or a self-computed digest alone is never sufficient proof that the game really ran.


## The Operator Kernel: the capability that takes over the work

The product goal is not to make the owner coordinate an expanding collection of agents and subsystems. NyaNinja must become the coordinating operator that understands the repository and its connected projects, chooses the next useful action, executes bounded work, verifies the result and preserves enough durable context to continue later.

This is a control-plane capability inside the existing Mission Core, not a second agent runtime.

### One operator, many bounded workers

The parent Mission owns the objective, requirement ledger, budget, deadline, risk policy, repository/base identity, continuation state and final evidence. It may delegate bounded tasks to specialist workers (for example researcher, architect, implementer, skeptic, browser tester or release reviewer), but those workers are execution roles—not independent owners of the project.

Every worker receives a scoped task packet containing:
- the parent Mission and task IDs, plan digest and lease fence;
- the exact repository, base commit, candidate/workspace identity and allowed paths;
- the relevant requirement IDs, prior evidence references and explicit unknowns;
- allowed capability IDs, resource limits, timeouts and expected output schema;
- the completion test and the condition that requires escalation to the owner.

Workers return structured observations, artifacts and evidence references. They cannot widen their own scope, approve their own work, change the parent objective, grant themselves credentials or promote a candidate. The parent reconciles conflicting reports and decides what to do next.

### Capability fabric and adaptive tools

The operator should discover tools by declared capability and contract—not by guessing tool names or hardcoding intent routes. A capability descriptor must state its version, input/output schema, risk class, effects, required permissions, isolation boundary, idempotency behavior, timeout, cost model and evidence it can produce.

The fabric should expose coherent adapters for:
- repository intelligence and Git operations: clone/fetch, inspect history, branches, worktrees, diff, commit, push, PR, review and merge;
- terminal environments: isolated Linux shells and, when available, Windows/PowerShell sessions, each with explicit workspace, process, network and lifetime boundaries;
- browser/webagent: research, authenticated user-approved sessions, Preview inspection, interaction, screenshots, console/network observations and reproducible browser tests;
- code/build/test/security/performance tools and deployment health checks;
- research sources, documentation, APIs and external AI-agent communication;
- existing NyaNinja systems: Mission graph, task workspace/CAS, RepairLoop, Failure Intelligence, Change Capsules, Reality evidence, game playtester, claim ledger, World Lab and progress ledger.

Adaptive tool improvement means the operator may notice a missing capability, research how to implement it, propose a new adapter or improve an existing one, and test it in an isolated candidate environment. It does not mean a model can silently rewrite a live tool or grant itself new authority. A tool change must pass schema/contract tests, permission and secret-isolation tests, adversarial tests, independent review and a versioned rollout. The tool being modified cannot be the sole verifier of its own replacement. Until promoted, the candidate tool remains unavailable to production Missions.

### Git and terminal must become real operator capabilities

The current read-only GitHub tools and repository snapshot provider are useful inputs but do not constitute a complete Git operator. The target implementation is a Mission-bound Git workspace broker backed by isolated, persistent-enough runner storage.

It should support multiple candidate worktrees from the same pinned base, full Git history when permitted, fetch/compare/rebase, conflict detection, commit creation and PR preparation. Each candidate has its own write scope and immutable identity. A trusted write-back broker validates the diff, policy, approvals and evidence before any push or PR action. Merge and deploy remain separate release actions with explicit authorization.

Terminal commands run only inside the selected isolated workspace. The operator may use PowerShell or a POSIX shell through runner adapters, but must never confuse a read-only diagnostic tool with a write-capable shell. Detached jobs, cancellation, process reconciliation, resource ceilings and uncertain-outcome handling are part of the contract. A timeout after a potentially completed external side effect becomes unknown until reconciled; it is not blindly replayed.

### Webagent and external AI collaboration

The webagent is an execution and observation capability available to the same parent Mission. It can research, inspect a candidate Preview, reproduce a bug, test a user journey and return evidence. Browser control is leased to one owner at a time; the human can take over, and the operator must re-observe before resuming.

The operator may communicate with external AI agents through explicit connectors or supported protocols. Treat every external response as an untrusted proposal: preserve sender and task identity, redact secrets, constrain the requested work, validate returned artifacts, and require independent verification. External agents cannot receive broad repository credentials or approve their own output. Delegation depth, concurrency, spend and message volume are bounded to prevent agent loops and runaway cost.

### Durable continuity: work that survives a single run

A long objective is a durable parent Mission, not one enormous model call. Each wake-up executes a bounded run, persists task transitions and evidence, then records a continuation decision. Durable alarms/scheduling may resume it later, subject to owner-configured budgets, quiet periods, stop/pause controls, lease validity and circuit breakers.

Studio can authorize that existing continuation path for the current compiled plan. After a completed owner run, an authorized Mission may start the next bounded wakeup through `/continuation/run`. Studio claims the composer, captures the authorized project, Mission and plan, and binds the request and stream to that identity before the paid POST. Stop, a new message or a Mission switch cannot retarget that wakeup. Stale continuation status replies are ignored. The checkpoint uses the Mission's authoritative `lastSeq`, so a history longer than one 500-event page does not block continuation. The continued Operator receives a bounded focus derived from the exact committed DAG: ready goals/dependencies, verified task IDs, verification-pending IDs and remaining statuses, not raw tool results or an invented new plan. A successful owner approval/choice continuation may trigger the same bounded opt-in path; a rejected or blocked wakeup displays a truthful pause instead of a working indicator. A locked stream refuses a frame explicitly bound to another Mission. Viewing a chat, reloading Studio, or an alarm still does not start a paid run.

On resume, the operator reconstructs state from the journal and verified artifacts—not from a guessed chat summary. It checks which actions completed, which are still running, which are unknown and which inputs have changed. Completed work is not repeated; stale work is re-planned; uncertain side effects are reconciled first. The owner receives concise reports that distinguish verified progress, blocked work, cost and the next proposed action.

### The operator's decision loop

1. Understand the owner's outcome and turn it into observable requirements; ask only when a missing decision materially changes risk or direction.
2. Inspect the live system, repository, history, connected tools and prior Mission evidence before proposing architecture.
3. Build a dependency map and identify the highest-leverage gap rather than starting another side project.
4. Form competing hypotheses or implementation strategies when uncertainty is material; choose the smallest experiment that can distinguish them.
5. Create isolated candidate workspaces from one pinned base and execute bounded tasks in parallel where conflicts and resource budgets permit.
6. Test candidates through the real build, unit/integration/security checks, Browser Run and domain-specific environments. Use independent holdouts and negative controls.
7. Let the skeptic attempt to falsify the preferred result. Feed reproducible failures into the existing RepairLoop and rerun the original failing scenario after repair.
8. Select only from candidates with complete, current, independently verified evidence. Preserve rejected candidates and the reasons they failed.
9. Integrate through workspace CAS or the trusted Git write-back broker, then retest the integrated result.
10. Continue the parent Mission, or stop and explain the exact blocker. Never report planned, generated or unknown work as completed.

### First acceptance target: one complete takeover mission

The first proof should be one real, bounded mission in which the owner gives NyaNinja a broad but concrete goal and the operator independently:
- inspects the relevant repository and existing subsystem connections;
- creates a requirement/dependency map and chooses the highest-value repair or improvement;
- creates two isolated candidates from the same Git base;
- uses terminal and repository tools to implement them;
- runs project tests and a real Browser Run against the exact candidate;
- asks an independent skeptic to challenge the result;
- repairs a demonstrated failure and reruns the original test;
- compares evidence, prepares a reviewed PR and presents a concise decision report.

The proof is not complete if it only creates a plan, writes a design document or returns simulated receipts. It must demonstrate real execution, durable resume, evidence provenance and a safe stop before any unauthorized merge or deployment.

### Implementation sequence and non-goals

1. Map every existing tool and subsystem into a versioned capability registry; identify duplicate or conflicting authorities and retire routes only after migration tests.
2. Add the Mission-owned operator state/continuation contract and a single dependency/evidence view.
3. Build the isolated Git workspace and trusted write-back broker; prove clone/worktree/compare/commit/PR preparation without merge authority.
4. Compose terminal, webagent, research and RepairLoop as typed Mission task adapters.
5. Prove the two-candidate end-to-end takeover mission above.
6. Add external-agent communication and adaptive tool proposals behind the same capability, policy and verification boundaries.
7. Add durable scheduled continuation only after pause/resume, unknown reconciliation, budgets and stop controls are proven.

Do not build a free-form recursive swarm, a second scheduler, a second journal, a second workspace authority, an unrestricted shell in the Worker, or a tool that can silently grant itself permissions. Intelligence should grow through better context, experiments, tool composition and verified learning—not through uncontrolled autonomy.


## Evolution Engine: a governed fleet of NyaNinja instances

The long-term ambition is to let NyaNinja create and operate multiple isolated NyaNinja instances as development instruments, then use their measured results to improve one shared product. These instances are not independent products competing for authority and are not an unrestricted recursive swarm. They are disposable or resumable Mission workers with different hypotheses, model configurations, toolsets and test environments.

### Instance roles

A fleet may contain:
- **Evolution Coordinator** — the parent Mission that defines the target, baseline, evaluation protocol, budget and promotion decision.
- **Architecture Explorer** — maps dependencies, proposes alternative system designs and identifies reuse or consolidation opportunities.
- **Implementation Instances** — isolated NyaNinja candidates that implement one bounded hypothesis each.
- **Toolsmith Instances** — build or improve one capability adapter in a sandbox, with no authority to activate it.
- **Adversarial Instances** — attempt to break candidate behavior, find security gaps, create counterexamples and challenge assumptions.
- **Benchmark Instances** — run identical, versioned tasks against candidates and collect comparable telemetry.
- **Integration Instance** — prepares the selected change for the parent repository; it cannot approve or merge its own work.

Roles are contracts and task assignments, not separate long-lived agent frameworks. All instances use the same Mission identity, task graph, evidence journal, policy engine, workspace broker and cost controls.

### A generation is an experiment, not a deployment

Each evolution cycle is immutable and reproducible:
1. Pin the parent repository commit, dependency lock, model/provider configuration, tool versions and baseline benchmark suite.
2. Define a measurable objective and pre-register acceptance criteria, security invariants, performance bounds and holdout tasks.
3. Create a small diverse set of candidate instances from the same baseline. Vary only declared factors (architecture, model, prompt strategy, tool adapter or implementation approach) so comparisons remain interpretable.
4. Give each candidate a separate workspace, credentials scope, network policy, resource budget and lease.
5. Run the same public benchmark suite and hidden/holdout tests. Record cost, latency, success rate, regressions, tool errors, recovery behavior and evidence completeness.
6. Have adversarial instances challenge the strongest candidates, including permission escalation, prompt injection, stale context, interrupted runs and uncertain external side effects.
7. Re-run promising candidates from a clean checkout and independently reproduce the claimed improvement.
8. Select a candidate only if it improves the predeclared objective without violating hard safety, reliability or maintainability constraints.
9. Integrate the selected diff into a fresh parent worktree, rerun affected tests and produce a reviewed PR with complete lineage.
10. Keep the parent unchanged if evidence is inconclusive. Record rejected hypotheses and why they failed so future cycles do not repeat them blindly.

A higher benchmark score is not enough if the candidate is less secure, harder to maintain, more expensive, or has weaker evidence. Selection is multi-objective and hard safety invariants cannot be traded for speed.

### Instance lineage and identity

Every child instance receives a signed-by-the-trusted-runtime lineage record (not a model-generated claim) containing:
- parent Mission, generation ID and candidate ID;
- parent commit and exact source tree digest;
- candidate commit/tree digest and workspace identity;
- model/provider and configuration identifiers (never API keys);
- exact capability and tool versions, policy profile and permissions;
- benchmark/evaluator versions, seeds, holdout-set identity and environment digest;
- resource budget, actual usage, timestamps and lease history;
- source receipts, test outputs, adversarial findings and independent review;
- promotion, rejection, quarantine or unknown outcome.

This lets the operator answer: which parent created this instance, what code and tools did it use, what did it change, what evidence supports the result, and which descendants inherited it?

### Preventing recursive explosion and correlated mistakes

The fleet is bounded by the parent Mission:
- maximum generation depth is one by default; a child cannot create grandchildren unless the parent explicitly authorizes a new generation;
- fixed maximum instance count, concurrency, wall time, token/tool spend and storage per cycle;
- no self-issued credentials, no privilege inheritance beyond the declared task scope and no access to production secrets by default;
- no child can change evaluation criteria after seeing results;
- no candidate can be its own independent verifier or approve its own promotion;
- no automatic promotion from benchmark score alone;
- kill switch, pause, cancellation, lease expiry and budget circuit breakers apply to the entire fleet;
- external AI responses and child reports are untrusted inputs until checked against artifacts and receipts.

Candidate diversity should be deliberate. Running the same model with nearly identical prompts many times can produce correlated errors rather than genuine independent review. Where practical, use different model families, strategies, tools and independent holdout evaluators, while comparing them on exactly the same task and evidence requirements.

### What a NyaNinja instance can actually be

An instance may be:
- a full isolated checkout of NyaNinja with its own local database and test configuration;
- a lightweight headless operator using only a subset of capabilities;
- a specialized tool-development sandbox;
- a benchmark/replay environment;
- a temporary Browser Run Preview of one candidate;
- a persistent but paused child Mission that can be resumed from its journal.

Do not deploy every candidate as a public Worker or give every instance a separate production database. Most candidates should be cheap, private, ephemeral sandboxes. Only selected artifacts move into the main repository; only explicitly approved releases become live deployments.

### First Evolution Engine proof

Start with three isolated candidates, not dozens:
- Candidate A: improve Mission context reconstruction and cross-repository system mapping.
- Candidate B: improve capability discovery and safe tool composition.
- Candidate C: improve independent verification and failure-driven RepairLoop orchestration.

All three start from the same pinned NyaNinja commit and receive the same benchmark tasks. The benchmark includes at least one real repository change, one terminal operation, one Browser Run scenario, one interrupted/resumed Mission, one adversarial input and one failed test that must be repaired and rerun.

The winner is not the most eloquent or the one that produces the largest diff. It is the candidate that completes more of the real tasks correctly, safely, reproducibly and at lower or justified cost, with independent evidence. The first cycle ends with a PR for review—not an automatic production replacement.

### Evolution is a product capability, not self-modifying authority

NyaNinja may research, propose, implement and test improvements to its own code and tools. The trusted runtime owns credentials, policy, promotion and release. A candidate cannot rewrite the evaluator, policy engine, evidence verifier or its own permission boundary and then use that modified boundary to certify itself. Changes to these roots require a separate protected review path and independent tests.

The long-term loop is:

**Parent Mission → isolated NyaNinja candidates → shared benchmark and adversarial trials → independent selection → reviewed integration → new pinned baseline → next generation.**

This creates compounding improvement without allowing uncontrolled self-replication, runaway cost or unverifiable self-approval.


## First executable Evolution Engine contract

The first code slice is now implemented in `src/core/mission-evolution-cycle.mjs` with tests in `test/mission-evolution-cycle.test.mjs`.

It provides:
- an immutable, digest-bound generation manifest pinned to one parent Mission, parent instance and base commit;
- a fixed objective, baseline, acceptance-check set and hard resource limits;
- two to six uniquely identified child candidates, with no child reusing the parent identity;
- result binding to the exact candidate instance, candidate SHA and common base SHA;
- required benchmark and verification digests, a reviewer identity distinct from both candidate and parent, and a fixed set of evidence-bearing checks;
- bounded cost and wall-time eligibility;
- deterministic winner selection against the predeclared baseline and minimum improvement threshold;
- an explicit `candidate_selected_for_review` outcome rather than merge, deployment or self-promotion.

The evaluator is a contract validator and deterministic selector. Hashes supplied in a report are integrity references, not proof that a benchmark or reviewer actually ran. A production adapter must resolve those references to trusted runner receipts and verify their provenance before calling this evaluator. `mission_intelligence_cycle` now compiles the existing evolution task plan and records an independent decision receipt, but it still does not provision child Workers/containers, clone repositories, start model sessions, or create credentials. Those remain later runtime integration steps.

### Next integration boundary

Use the existing Mission task graph and scheduler to execute the candidate assignments as bounded parallel tasks under one parent Mission. Each child receives a task-scoped immutable workspace and least-privilege tool profile; the parent owns cancellation, budget and leases. Existing task-workspace CAS and independent review remain the only path for integrating edits. A separate evaluator task consumes verified candidate results, and the final selected diff is prepared as a PR for human review.

Do not let child instances create their own child generations by default. The parent Mission creates the candidate set, the scheduler owns execution, and the policy layer—not a model response—decides whether a new cycle or any write-back is allowed.


## Runtime wiring boundary (December 2026)

The first runtime increment should reuse the existing execution-agent/container boundary rather than create a second agent runtime.

### Candidate isolation mapping

- `executionNamespaceFor(projectId, projectKey)` derives a separate `exec-<sha256>` Durable Object name from the project identity and execution key.
- The Mission workspace-group contract derives a unique `workspaceKey` for every candidate from the parent Mission, group, candidate identity and pinned base SHA.
- The intended adapter maps each candidate to its own execution-agent identity using that candidate's `workspaceKey`. It must never reuse the owner's ordinary project execution key or a sibling candidate's key.
- `NyaNinjaExecutionAgent` already owns the container-backed terminal. `executeTerminal` requires a Mission run fence, checks that fence before and during execution, and persists the container snapshot. The Docker image already includes Git and Git LFS.
- Candidate commands must run only in that candidate's container and must not import or export the parent's mutable project workspace snapshot. Candidate results return as a bounded diff/receipt for independent review.

This is a wiring design, not a claim that the candidate execution adapter is already live. Until that adapter exists, the workspace-group manifest does not create containers or clones.

### First Git runtime scope

1. Parent Mission persists the immutable group manifest and its digest before provisioning.
2. Provision each candidate under its unique execution identity; record the DO/container identity and lease fence.
3. For public repositories, clone into a fixed candidate-owned directory, check out the exact full base SHA in detached mode, and verify `git rev-parse HEAD` before marking the workspace ready.
4. Verify the clone has the expected repository origin, no unexpected worktree, and no pre-existing candidate changes.
5. Expose bounded operations only: status, log, diff, branch creation inside the candidate clone, fetch of an explicitly pinned ref, and terminal execution under the same Mission fence.
6. Export a candidate result as a bounded patch plus base SHA, candidate SHA, changed-path manifest and verification receipts. The parent Mission and a distinct evaluator decide whether it may proceed.
7. Clean up only after a durable stopped/archived receipt; an uncertain cleanup remains unknown and is reconciled before reuse.

Private-repository cloning is blocked until a credential broker can provide short-lived, repository-scoped Git transport without placing credentials in the candidate environment, command line, shell history, process arguments, files or model context. The current GitHub repository provider is read-only and must not be described as a clone credential broker.

### Non-negotiable write-back boundary

The first Git runtime must not push, open PRs, merge, or deploy. Those actions belong to a separate trusted broker and are not exposed as candidate terminal permissions. Candidate permissions are allowlisted; unknown permission names fail closed. A candidate may produce a proposal and evidence, but it cannot approve its own evidence, alter the parent Mission's budget or lease, or promote its own commit.

The unique execution identity is necessary but not sufficient for isolation: the runtime must also prove that no shared writable volume, project snapshot, credential, browser session or mutable journal is shared across candidates. A distinct name alone is not a security proof.


## Causal inertia and dependency impact integration (December 2026)

The existing Operator loop now composes evidence layers rather than creating a second agent runtime:

- progress-ledger classifies new observations, repeated failures, regressions and resolutions. Each transition carries a stable, non-secret fingerprint.
- mission-inertia-controller maintains bounded, decaying failure history in the agent checkpoint. Repeated failure can pause only the matching tool/failure strategy; verified resolution clears that pause. This is strategy guidance, not an authorization grant or a system-wide execution lock.
- RunJournal accepts validated causal links from a new Mission decision receipt to an earlier receipt in the same run. The causal edge is included in the existing SHA-256 chain and cannot point to an unknown parent.
- mission-dependency-impact builds a deterministic relative-import graph from an immutable workspace snapshot and computes direct/transitive dependents plus affected tests for a proposed edit set. mission-task-workspace includes the impact digest and report in the independent-review request and candidate digest.

These are static/source-level aids. The import graph does not claim complete runtime, reflection, package-alias or generated-code coverage. Affected-test discovery is a recommendation to the verifier, not proof those tests ran. Freeze decisions do not revoke capabilities or replace Mission leases. The journal's hash chain detects mutation relative to a trusted tip; it is not a digital signature or external timestamp.

## Mission agent-team communication (December 2026)

The first agent-to-agent communication primitive is implemented in
`src/core/mission-agent-team.mjs`. It binds sender identity in the trusted
tool factory, validates typed message kinds (`proposal`, `question`,
`evidence`, `challenge`, `handoff`, `decision`, `status`), resolves
recipients against the registered bot profile registry when available, and
appends messages as `mission.agent_message_posted` events through the existing
Mission coordinator. Inbox reads are scoped to the recipient/team and support
sequence cursors. The underlying event scan is bounded to the newest 500 Mission
events; if a caller's cursor predates that window, the tool returns
`cursor_expired` rather than silently skipping potentially unread messages. The message event is part of the Mission event log; no second
chat store or agent runtime is introduced.

The Operator now exposes this tool for Mission-scoped team messages and inbox
reads, and the Mission reducer stores message counts plus a compact last-message
projection. The full message remains in the append-only Mission event log.
This does not yet spawn independent model sessions or poll inboxes for each
worker. Per-worker tool binding, proof that each recipient is assigned to the
current Mission, task-scheduler handoff, bounded agent-to-agent turn budgets,
and a dedicated chat timeline UI remain next integration steps. A registered
profile is not itself proof that it is assigned to a particular Mission; the
worker runtime must enforce that assignment before exposing the mailbox.
