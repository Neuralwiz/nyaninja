# Closed-loop intelligence map

Status: integration map for the closed-loop decision, digest-bound Mission frontier, public source diagnosis and owner-approved GitHub writeback. This is not a deployment attestation and not a claim that NyaNinja already improves itself.

## Decision

NyaNinja should become better at verified work by connecting the Operator, Mission runtime, recovery, strategy ranking, verification and scoped experience. It should not add a second intelligence engine, journal, scheduler or memory store.

The commercial first target is autonomous software maintenance of a bounded codebase. New domains stay behind that proof.

## Implemented source paths (not a live attestation)

| Step | Connected path | Boundary |
|---|---|---|
| Observe | `github_diagnose_source` and `github_inspect_public_source` read confirmed-public source. The run journal, progress ledger and observation chain record later faults | Observation is not goal proof. Public blob reads must match the Git blob digest after GitHub's wrapped base64 is decoded |
| Understand | `execution-recovery.mjs` classifies failed, blocked and unknown outcomes | Diagnosis does not retry or authorize |
| Plan | `mission-tool-focus.mjs` ranks registered tools from declared capabilities, effects, preconditions, verified experience, current observations and cost. Name lists remain a compatibility baseline. Predictive Capability Intelligence names the cheapest diagnostic and known blockers before another paid model call | Ranking and prediction are not permission |
| Experiment | Mission Twin and evolution cycle can compare bound trials. `mission_intelligence_cycle` can hydrate journal-backed Research Memory and record an independent candidate decision | Not an automatic production promotion path. Candidate selection remains review-only |
| Execute | Agent loop, Mission scheduler, policy and isolated executors | Unknown non-read outcomes stay unknown |
| Verify | `closed_loop.decision` reads independent Mission verification from the current run journal | A successful tool call is not success. A later failed reverification overrides an earlier pass |
| Learn | Causal lessons, experience consolidation, and digest-bound verified-experience lessons in the existing project memory | A Mission task counts as learned success only with passed verification bound to a result digest. A later Mission may reuse a verified lesson as historical evidence. Tool success alone is not eligible |
| Continue | Mission supervisor and Operator focus share one digest-bound task frontier. Before each Operator model call, `mission.intelligence` recomputes a fail-closed snapshot from the current journal, open plan, stall count and engineering evidence | Supervisor does not choose the repair. Status-only verification does not unlock dependent work. The intelligence snapshot never authorizes tools or claims success |

The `closed_loop.decision` receipt binds those existing outputs into one next action after a tool failure. It reads the current run journal, so Mission verification written during the same run is visible even when the agent loop did not append that receipt itself. Unknown writes become `reconcile` with `retryAllowed: false`. If the tool exposes a read-only `reconcile` adapter, the same run performs that check immediately. Provider evidence may prove the write completed, in which case the stored result is reused and the original write is not executed again, or prove it never landed, in which case the pending fence closes and only a later explicit retry may run. Ambiguous evidence leaves the operation unknown.

Before every model call the same Operator loop also recomputes a `mission.intelligence` snapshot from the current journal, open plan, stall count and engineering evidence. That snapshot now includes a receipt-derived observation working set: project/repository identity, still-valid source reads, isolated checkout commit, revision- or commit-invalidated observations, repeated identical reads, and remaining knowledge gaps. Beacon uses those gaps to prefer diagnose, verify or observe before treating a tool receipt as progress. The same snapshot also recomputes a receipt-bound causal hypothesis set: a failed guessed path is refuted, a search hit can support an implementation locus, a failed check after a patch refutes that repair, repeated identical failed checks request a strategy change, and a later revision or commit invalidates supported or confirmed conclusions. Confirmation still requires independent verification. Mission Twin and SubNinja perspective receipts may challenge a hypothesis; they cannot confirm it. Refuted hypotheses survive context compaction and same-run resume because they are recomputed from the hydrated journal, and they steer the already authorized catalog toward a different probe. The interrupt/resume contract is intended to preserve the same run for a paused Mission; verify checkpoint and identity on each real resume. Mission continuation after a settled run starts a new run journal and re-observes the current workspace. The same snapshot then reorders the already authorized tool catalog: diagnose and stale-source gaps raise inspect tools, a write without a later check raises verification tools, and a repeated identical read is demoted so the next unmet information need can surface. Empty working sets stay off simple turns and do not change catalog order. The working set is recomputed from the RunJournal. It is not a second memory store, not permission and not proof. A later Mission can also receive digest-bound verified-experience lessons from project memory as historical evidence; those lessons do not mark the current goal verified. After context rebase, the mission brief carries the same working set so a compacted conversation does not have to rediscover unchanged files. Workspace file reads record the durable revision they observed. Large-repository work uses `product_source_checkout` in `/opt/nyaninja-source`; an unchanged checkout of the same commit is reused, and a dirty checkout is preserved. An open plan keeps the loop working instead of accepting an early final answer; the stall stop remains the no-progress brake. A repeated identical final with no new evidence stops as `completed_with_caveat` with the checkpoint saved. A later chat continuation can resume a compatible paused run and original goal with its journal and plan; a settled run has a different lifecycle. Chat completion reports model calls, measured cost and remaining open steps. After a run, digest-bound independent verification can persist a lesson into the existing project memory so a later Mission can reuse it as historical evidence.

## What is still unproven

- One live model-driven defect repair in this repository through observe → patch → independent verification → PR, without the model grading itself. `scripts/run-adaptive-mission-acceptance.mjs` exercises the Operator loop, isolated workspace, obstacle recovery, interruption resume and independent tests; without a configured model endpoint that run is loop evidence, not live model autonomy.
- Mission Twin or evolution selecting a strategy that later wins on an unseen holdout task.
- Experience compounding that measurably lowers cost or failure rate against a frozen baseline.
- Production deployment of this decision path.
- A live owner-approved GitHub writeback. Publishing still requires a contents-write grant and an owner permit, and it never updates the default branch. Owner chat must also expose the `github.writeback` capability; delegated grants stay read-only.
- Delegated production missions from this development environment. Earlier delegated checks were blocked by Cloudflare Access without an owner session or service token. Recheck access and the exact deployed revision before reporting current status.

Investigation observers now locate registered tool `name` fields as well as JavaScript declarations, skip comment-only mentions, and report `fileCount` plus `truncated` when a source list exceeds 100 files. `scripts/run-coevolution-iteration.mjs` pins the evaluated commit, reruns bounded investigations with independent verification, and keeps live model autonomy `not_run` unless a delegated grant actually executes.

## Pending changes and evidence discipline

Surgical Repair and intent-scope changes must be evaluated on their actual merged revision. Do not treat PR #487 or any other pending branch as main or production functionality. Distinguish a source-level decision, a registered tool, a fixture result, a live model-driven result and a deployed smoke test. Each needs its own evidence.

## Next gates

1. Keep the closed-loop decision fail-closed: unknown effects reconcile, missing verification stays `not_run`, and no decision grants authority.
2. Run one bounded self-maintenance task on this repository and record baseline, candidate, verifier and cost on the same Mission.
3. Only after that, admit a strategy through Mission Twin holdout comparison.
4. Build a frozen benchmark of real maintenance tasks before claiming improvement.

Do not expand into accounting, administration or robotics until the software-maintenance loop has that evidence.
