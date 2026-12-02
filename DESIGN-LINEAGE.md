# Design lineage: what NyaNinja adopts—and what it refuses

Based on inspection of current Neuralwiz repositories. This records design decisions, not a claim that every capability is already ported.

## Planka
Adopt chat-first product workflow, durable project continuity, one authoritative job/journal/project lifecycle, Cloudflare-native persistence and isolated build/browser execution where appropriate, proportionate tests, and clear separation between source, tests, deployment and live browser evidence. Do not copy every product-specific route, flag or legacy module, nor build a dashboard for every internal capability.

## Serpent
Adopt one agent loop (think → choose typed tool → execute → verify → continue), model-selected tools filtered by actual availability, adapter-enforced policy, receipt-backed action claims, per-run/daily budgets, bounded steps, deterministic idempotency and owner approval for external side effects. A durable append-only journal with sequence numbers and SHA-256 hash chaining is a core pattern. Do not inherit provider-specific assumptions or keyword routing as a substitute for tool policy.

## Serpent Omega
Adopt multiple distinct repair hypotheses against one observed failure, error fingerprints, strategy history, critic/evaluator separation, targeted verification followed by full verification, isolated worktrees and human-controlled promotion. Critical limitation: its README explicitly says generated patches and tests still run on the host rather than in a real sandbox. Regex cheat guards are not a security boundary. NyaNinja must not present worktree isolation as sandboxing.

## NinjaBuild
Adopt candidate worktrees, targeted test selection, full-suite final verification, strategy memory and cost-aware evaluation. Critical defect found: current Meta-Forge checks whether proposed oldText anchors exist in candidate worktrees and increments an applied count, but does not actually apply those edits before evaluation. That cannot establish a verified candidate. Current Omega Forge applies exact edits in worktrees but lacks a technically enforced per-experiment allowedWritePaths policy that freezes tests, contracts, security policy and CI gates.

## Current Ninja
Adopt one Operator owning mission/project state, durable project context, append-only evidence, source-bound repair governance, browser receipts and actual screenshot evidence, plus game/asset production knowledge and Reality Loop concepts. Do not copy every legacy module boundary or flag; port behavior and contracts that remain useful.

## Integration rule
A capability enters NyaNinja only after its implementation and dependencies are inspected, security assumptions are documented, its contract fits the shared Operator/project/journal/policy model, it has real code and tests here, and its output is recorded as evidence with an honest verification level. The target is one coherent system with specialist capabilities—not a federation of agents inventing separate truths.
