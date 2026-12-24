# Code-first source inspection P0

Status: implemented candidate on the P0 branch. Not a production deployment.

Baseline measurement SHA: `4baa29ecfc7265253728804f0dfc0d5ce0164fe5` (`main`).
Integration base: `development`.

## Principle

Code handles what is known. Models handle what requires reasoning. Evidence connects both.

This change stays inside the existing Operator, Mission, journal and tool registry. It does not add a second agent loop, planner or memory store.

## Root causes on the baseline

- `Hur fungerar NyaNinjas chat?` matched ordinary knowledge questions, so the turn used no tools.
- `Läs src/core/agent-loop.mjs` was not an engineering verb, so the full catalog loaded.
- `Kartlägg verktygsregistreringen` and architecture analysis missed the inspect catalog.
- `Jämför agent-loop.mjs och chat-policy.mjs` matched public research.
- Inspect capabilities included `github.repositories.read` and `mission.plan.commit`, which also exposed writeback prepare/verify and Mission plan commit.
- `initialInspection` called `github_diagnose_source` with empty arguments, and diagnose defaulted the repository to `Neuralwiz/nyaninja`.
- Named-file reads waited for a model decision.

## What changed

- Distinct source-inspection intent, separate from repair.
- Explicit inspect allowlist enforced in `toolsForModel` and `authorizeChatTool`.
- Named-file fast path only when repository and exact path are known. Unknown identity stops and investigates.
- Deterministic diagnose, SHA pin and file read run through the existing dispatcher before the first model call.
- Evidence records path, commit SHA, content hash and line range.
- The inspect allowlist also gates `update_plan`. That tool may only update in-memory mission plan state; it cannot change the owner goal or reach writeback, workspace mutation or commit tools.
- Named-file evidence stays unread when repository, path or commit SHA diverge from the diagnosed pin.
- Diagnose on the inspect path requires an explicit repository and does not default to `Neuralwiz/nyaninja`.
- A ready named-file target still starts with GitHub diagnose even when a Studio workspace already has files.
- Bound Studio workspace Mission work stays on the engineering catalog. Independent verification, workspace mutation and requirement registration are not GitHub source inspection, so Mission plan commit and DAG tools remain available.

## Remaining live-chain limits

- GitHub diagnose and public inspect tools are registered only for an owned Studio project. Anonymous chat without that project cannot execute the named-file GitHub path.
- `update_plan` remains a loop-native mission-memory tool. It does not go through `authorizeChatTool`, so a lost mission lease is not rechecked on that call.
- Live model rounds, tool calls, repeated reads, cache hits, duration, cost and answer quality are still `not_run`.

## Measurement

Policy classification, prompt character estimates and inspect catalog size are measured locally.
Live model rounds, tool calls, repeated reads, cache hits, duration and cost remain `not_run` until a real mission supplies them.
The seven baseline prompts must be measured on an owned project session, because that is where the GitHub inspect tools are registered.

## P1 proposal

After this P0 candidate is verified, the next bounded step is deterministic observation batching and parallel revision-pinned GitHub reads:

1. Reuse the named-file evidence record as the unit of a batch.
2. Issue independent revision-pinned reads together only after the commit SHA is known.
3. Keep writes, approvals and snapshot mutations serial.
4. Measure repeated reads and cache hits on the same seven prompts before widening the batch.

Do not start P1 in this change.
