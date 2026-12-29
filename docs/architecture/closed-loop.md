# Closed-loop engineering contract

NyaNinja should have one execution loop and one authoritative project truth. Domain capabilities (repository, browser, game runtime, build, tests) are adapters used by the loop, not separate agent/task engines.

## Loop

```text
goal
  → inspect authoritative project state
  → capture baseline + immutable manifest
  → state a falsifiable hypothesis
  → create isolated candidate workspace
  → apply smallest scoped patch
  → execute frozen checks
  → observe real outputs
  → minimize counterexample on failure
  → evolve adversarial cases from measured gaps
  → independent verification
  → evidence receipt
  → approval / compare-and-swap promotion
  → post-promotion verification
  → rollback + rollback verification on failure
```

## Sovereign patterns reused

Sovereign's `authenticity/loop.py`, `adversaries.py`, `evolve.py`, and `gaps.py` implement a useful generator → scorer → gap scanner → evolved-child loop. Its Twin Protocol also keeps an authoritative server state, separates shadow learning from protected state, and requires a deliberate promotion workflow. NyaNinja adapts these as general engineering patterns; chess-specific detectors and mouse-DNA code are not copied.

## Trust boundaries

- Candidate code must never modify the evaluator, tests, security policy, schemas or CI gates that judge it.
- A candidate workspace is not a security sandbox merely because it is a separate directory or git worktree.
- Model-generated code must not execute on a host with ambient secrets or unrestricted network/filesystem access.
- A timeout is an unknown outcome until the executor proves the process stopped or reconciles side effects.
- A hash proves content identity relative to a trusted digest; it does not prove semantic validity.
- A holdout is not independent if candidate code can read or mutate it.
- Promotion requires evidence bound to baseline, candidate, evaluator, environment and exact test outputs.
- External/destructive actions require a short-lived permit bound to exact arguments and atomically consumed by the executor.

## Current implementation boundary

The implemented chat loop records one `closed_loop.decision` after a failed, blocked or unknown tool outcome. That decision is composed from the existing recovery classifier, adaptive strategy ranking, the current run journal and independent Mission verification. It reads `mission.task_completed` and `mission.task_reverified` receipts, including verification written during the same run. A successful tool call is not verification. A successful `terminal_exec` is an observation or execution receipt unless it matches the exact workspace-check contract (`workspaceCheck`). A `checkInputsDigest` is runtime-stamped evidence for that contract and is never a self-declared proof. A passed terminal check also requires that stamped digest. Bounded terminal stdout/stderr is retained as a revision-bound observation and is never treated as a passed check. A later workspace mutation or revision change invalidates that observation. A failed engineering check is not a disproven tool strategy: the identical check must be allowed to run again after a product-source edit, because that edit does not change the Studio workspace revision. Repository diagnosis and `product_source_checkout` are not source reads. A GitHub inspect receipt, or a successful content read of a file in the verified checkout, is required before an own-codebase repair can settle as `completed`. Substantial repair also requires registered owner requirements and journal-bound proof of the independently verified Laboratory patch digest. A failed non-check terminal command becomes `terminal_command_failed` and asks for diagnosis. A command that invokes a test runner and prints TAP `not ok` or `# fail` is a failed test even when the recorded exit code is 0, including for engineering `workspaceCheck` receipts in `/workspace` and `/opt/nyaninja-source`. The existing journal then projects a compact failed-candidate brief: patch digest, failing assertions, rollback status and the receipts that may be reused. Saving that checkout with `product_source_save_patch` persists the current diff; it is not a new source candidate. Independent verification for that repair is the digest-bound `laboratory_verify` or `mission_laboratory_verify` receipt, not a constructor test. Ordinary-chat Laboratory calls validate and, when the saved patch identity is already known, bind `commitSha` and related verify arguments before a Mission task is committed. Invalid arguments stay uncommitted and return the missing argument names. A Mission-bound isolated checkout may edit ordinary source and ordinary product tests required by the task; deploy config, secrets, CI, policy and runtime-core files stay protected, and a policy rejection stays uncommitted and `blocked` rather than `unknown`. Replay `independentVerification` is `passed` only when a verifier receipt binds the delivered patch digest; an earlier plan-task completion is `not_run`. That brief does not treat a passed check more loosely, and it does not approve a repair. A terminal workspace sync that saves or deletes files invalidates prior reads of those paths and leaves `check_missing_after_write` until a later classified check. An Active Experiment Selection receipt is recorded as `selected_not_executed`, asks the next decision to observe/measure that experiment, and is not verification. Historical receipts stay historical and cannot verify the current revision. Prior-run independent verification is projected as historical continuity evidence only. A later failed reverification overrides an earlier pass. The decision can require reconciliation, handoff, argument correction or a registered alternative. It cannot authorize a tool, retry an unknown mutation, promote a change or treat a missing verifier as success.

The same loop recomputes a non-authorizing `mission.intelligence` snapshot before each model call from the live run journal, including Mission verification written during the same run. It keeps working while plan steps remain open, and persists a verified-experience lesson only when independent verification is digest-bound and passed. An unresolved unknown write from a prior Mission run still forces `reconcile` and cannot authorize a repeated mutation. After context rebase or checkpoint compaction, the mission brief recomputes the observation working set and causal hypotheses from current receipts plus namespaced historical receipts, bound to the current workspace revision. A repeated final answer with no new successful tool evidence is nudged within the existing continuation budget, then stops as `completed_with_caveat` and keeps the Operator checkpoint. An ordinary chat continuation can resume a paused Mission run when its identity, checkpoint and recovery prerequisites match. A settled run may instead start a new run under the existing Mission. Resume is a contract, not a guarantee of success for every production session. The chat completion event reports model calls, cost, open plan steps and successful tools. If a compiled DAG exists, the resumed Operator also receives the existing digest-bound continuation focus. Authorized autonomous wakeups remain on the existing `/continuation/run` path and still require owner authorization. An expired Mission lease alone never authorizes resume or takeover; an interrupted running lease can be settled as unknown only with a host-idle termination proof bound to the previous run, attempt and host epoch.

Experience consolidation counts a Mission task as success only when that receipt binds a passed independent verification to a result digest. Public source diagnosis can read this repository without a private GitHub connection. GitHub blob reads accept the API's wrapped base64 and still require the Git blob digest. Saved patches can be prepared for writeback, and publish stays behind an owner permit. Mission Twin, evolution cycles and capability-graph paths still evaluate or describe work. `mission_intelligence_cycle` now hydrates verified research history, ranks a research frontier and records an independent evolution decision for review. The Cognitive Skill Engine crystallizes independently verified investigation experience into Pattern Engine skills; see [Cognitive Skill Engine v1](./cognitive-skill-engine-v1.md). The Product Reality Loop can discover, isolate, repair and independently re-verify injected website faults on the existing Operator and `project_build` path; that fixture proof is not yet an unseen production task. Experiment 001 remains a separate promotion/rollback proof against a volatile reference store. See [Product Reality Loop](./product-reality-loop.md).

See [Closed-loop intelligence map](./closed-loop-intelligence-map.md) for the current connection state and the next acceptance gates.

## Source navigation and maturity

Read `src/core/agent-loop.mjs` for execution and recovery, `src/core/closed-loop-decision.mjs` for non-authorizing decisions, `src/core/investigation-target.mjs` for observation freshness, `src/core/causal-hypothesis.mjs` for hypotheses, `src/core/receipt-applicability.mjs` for evidence identity, and `src/core/mission-tool-focus.mjs` for tool ranking. A failed observation is classified before it can affect a hypothesis. Missing required identity stays unknown and never counts as a match. Shared absence of `workspaceRevision` is not sameness: unversioned negative knowledge may be reused only when the same run is bound and the journal records no intervening workspace mutation. Otherwise the comparison stays unknown. Cognitive Delta reconstructs reads and mutations in journal order, treats unknown mutations as unknown, matches receipt identities exactly, and keeps invalidated hypotheses separate from refuted ones. Unknown or undeclared dependency impact stays incomplete and invalidates reuse. A matched incremental proof is a projection check, not independent re-verification. Mission intelligence cache identity includes the capability diagnostic, blocker count, continuation reason and declared domain dependencies that the snapshot actually reads. Cached snapshots must match a fresh full reconstruction of the same journal. Historical receipts stay in the journal; later evidence can contradict, narrow or reactivate a conclusion without deleting that history. Ranking uses declared capabilities, effects, preconditions, verified experience, current observations and cost, with the previous name lists kept as a compatibility baseline. Ranking may reorder the authorized catalog; it does not drop authorized tools. The Operator keeps the first tool-schema order for prompt cache and sends a compact current decision view after later observations. `capability_acquire` remains available for discovery. The loop windows older tool output in the outbound model request while the journal keeps the full receipts. These are parts of the existing loop, not additional authorities. Pending PRs (including Surgical Repair) are not part of main until merged. Source inspection does not establish live deployment or unseen-task autonomy.

## Acceptance rule

A loop is complete only when one real task can be run from baseline to verified result, and when injected failures prove that it refuses promotion, preserves the baseline, records uncertainty, and recovers safely.


## Reality-Closed-Loop Intelligence

The expanded research synthesis, proposed Runtime State Gate, layered Critic, shadow policy, critic calibration, counterfactual replay, causal repair learning and phased acceptance gates are documented in [Reality-Closed-Loop Intelligence](https://github.com/Neuralwiz/nyaninja/blob/e5f75c3b4c2fde3712771c6b0a4f788f3eba63f6/docs/architecture/reality-closed-loop-intelligence.md). That document is a proposal, not a claim that the capabilities are implemented.


## Runtime Reality hardening

The Reality-specific contract, predicted failure register and dependency-aware implementation overlay live in [Reality-Closed-Loop Intelligence](https://github.com/Neuralwiz/nyaninja/blob/e5f75c3b4c2fde3712771c6b0a4f788f3eba63f6/docs/architecture/reality-closed-loop-intelligence.md) and [the implementation roadmap](https://github.com/Neuralwiz/nyaninja/blob/e5f75c3b4c2fde3712771c6b0a4f788f3eba63f6/docs/architecture/implementation-roadmap.md). In particular, action delivery is at-least-once with durable deduplication/reconciliation—not assumed exactly-once; semantic hashes are contract projections, not raw scene dumps; and statistical Early-N must never delay confirmed integrity/security failures.


## Core–Adapter–Product boundary

Core owns mission truth, policy and proof; adapters own observation and execution; products own intent and experience. The versioned adapter declaration and its deliberately limited validator are specified in [Core–Adapter–Product Boundary](./core-adapter-product-boundary.md). A valid declaration is not proof that a capability works: trusted conformance runs must bind the adapter source, evaluator and environment before any capability is treated as verified.

Historical research links above are not active implementation instructions. Preserve these acceptance constraints: confirmed integrity/security failures fail closed immediately; correlated samples do not inflate statistical evidence; replay requires bound source and environment identity; unknown side effects are reconciled before retry; strategy memory is scoped and cannot expand its own budget or permissions; retention must preserve live Mission evidence; signing integrity is distinct from semantic validity and evaluator trust. Inspect the current implementation and tests before changing any of these boundaries.
