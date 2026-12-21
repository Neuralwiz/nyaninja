# Closed-loop intelligence map

Status: current source map for `main` plus the closed-loop decision slice. This is not a deployment attestation and not a claim that NyaNinja already improves itself.

## Decision

NyaNinja should become better at verified work by connecting the Operator, Mission runtime, recovery, strategy ranking, verification and scoped experience. It should not add a second intelligence engine, journal, scheduler or memory store.

The commercial first target is autonomous software maintenance of a bounded codebase. New domains stay behind that proof.

## What the live loop already does

| Step | Connected path | Boundary |
|---|---|---|
| Observe | Run journal, progress ledger, observation chain on browser/build faults | Observation is not goal proof |
| Understand | `execution-recovery.mjs` classifies failed, blocked and unknown outcomes | Diagnosis does not retry or authorize |
| Plan | `mission-tool-focus.mjs` and `adaptive-strategy.mjs` rank registered tools | Ranking is not permission |
| Experiment | Mission Twin and evolution cycle can compare bound trials | Not invoked automatically by the chat loop |
| Execute | Agent loop, Mission scheduler, policy and isolated executors | Unknown non-read outcomes stay unknown |
| Verify | `closed_loop.decision` reads independent Mission verification from the current run journal | A successful tool call is not success. A later failed reverification overrides an earlier pass |
| Learn | Causal lessons and experience consolidation | A Mission task counts as learned success only with passed verification bound to a result digest |
| Continue | Mission supervisor decides whether a checkpointed Mission may wake | Supervisor does not choose the repair |

The `closed_loop.decision` receipt binds those existing outputs into one next action after a tool failure. It reads the current run journal, so Mission verification written during the same run is visible even when the agent loop did not append that receipt itself. Unknown writes become `reconcile` with `retryAllowed: false`. If the tool exposes a read-only `reconcile` adapter, the same run performs that check immediately and closes the pending effect only when provider evidence proves completion. The original write is not executed again.

## What is still unproven

- One real defect in this repository repaired through observe → patch → independent verification → PR, without the model grading itself.
- Mission Twin or evolution selecting a strategy that later wins on an unseen holdout task.
- Experience compounding that measurably lowers cost or failure rate against a frozen baseline.
- Production deployment of this decision path.

## Next gates

1. Keep the closed-loop decision fail-closed: unknown effects reconcile, missing verification stays `not_run`, and no decision grants authority.
2. Run one bounded self-maintenance task on this repository and record baseline, candidate, verifier and cost on the same Mission.
3. Only after that, admit a strategy through Mission Twin holdout comparison.
4. Build a frozen benchmark of real maintenance tasks before claiming improvement.

Do not expand into accounting, administration or robotics until the software-maintenance loop has that evidence.
