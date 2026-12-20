# NyaNinja consolidation journal — 2026-12-20

Status: in progress. Resume from this file if the session ends.
Baseline main at start: `3021c980a346a5b41b31f98e32071f652c9628d4`
Working branch: `cursor/consolidate-nyaninja-main-01f8`

This is an engineering consolidation, not a feature program. Unique work is judged by comparing branch trees and patches against current `main`, not by PR titles.

## Inventory snapshot

- Open PRs: 14 (12 drafts, 2 ready). All 14 are dirty/unmergeable against current main.
- Remote branches besides main: 384.
- Open issues that are not PRs: 9 (`#362`, `#321`, `#203`, `#200`, `#197`, `#169`, `#137`, `#134`, `#59`).
- Main CI at start: `verify`, Studio reliability proof, Web agent Chromium proof, and Cloudflare Workers Builds all succeeded for `3021c980`.
- GitHub reports `main` as unprotected. Deploy still requires the exact-SHA `verify` gate.

## Classification rules

- **Integrated**: unique commits are already in main, or the same files/behavior exist in a newer mainline form.
- **Superseded**: merging the branch would delete newer main code.
- **Valuable and missing**: unique behavior is absent from main and fits the existing Operator / Mission / journal / Quality Director path.
- **Out of scope / incomplete**: new product surface, prompt-only draft, or unfinished experiment that is not a connected runtime slice.

## Open PR decisions

| PR | Branch | Decision | Reason |
|---|---|---|---|
| 368 | `feat/open-ended-game-engineering` | Rescue comparison helper only if still missing after evidence-loop | Draft; helper is unwired. `codex/mission-evidence-loop` already contains the same `experiment-comparison.mjs`. |
| 363 | `feat/compute-runtime-foundation` | Do not merge | Incomplete opt-in native runtime. Related issue `#362` remains open. Not a connected production slice. |
| 354 | `fix/browser-observation-state-main` | Close as superseded | Main `browser-world-state.mjs` is newer and larger. The PR would delete later observation handling. |
| 336 | `fix/context-scoped-science-guidance` | Candidate rescue after evidence-loop | Unique capability-scoped research/workflow guidance modules are absent from main. Must be rebased semantically onto current Worker prompt assembly. |
| 320 | `feat/engineering-workflow-guidance` | Close guidance as already recovered; do not import wave coordinator blindly | `#357` recovered engineering guidance. Wave coordinator is additional Mission machinery and is not on the evidence-loop. |
| 319 | `feat/game-continuation-contract` | Close as superseded | `#358` recovered project-bound continuation. Main guidance is newer. |
| 322 | `fix/chat-fast-feedback-cost-recovery` | Partial rescue only if still missing | Main already treats `COST_CEILING_EXCEEDED` as a budget block and returns collected sources. Remaining unique bits: reasoning-progress event, cheaper ordinary-turn routing. |
| 318 | `feat/unified-operator-identity` | Do not merge as-is | Mostly prompt/docs identity text. Revisit only if current Operator identity is still contradictory. |
| 286 | `feat/browser-world-state-mainline` | Close as superseded | Main already has a later `browser-world-state` implementation. |
| 306 | `feat/game-continuation-and-asset-diagnostics` | Close as superseded | `game-asset-inspection.mjs` on the PR is identical to main. Remaining diffs would regress later chat/policy code. |
| 285 | `feat/analyst-grade-understanding-and-chat-polish-2026-12-19` | Do not merge | Would rewrite current Studio CSS and runtime after the premium Studio integration. |
| 290 | `feat/game-asset-run-policy-mainline` | Close as superseded | Main already enforces durable asset USD budget, per-run failed-call ceiling, and `GAMEPLAY_KEYS` in `artifact-gameplay-probe.mjs`. |
| 287 | `feat/guided-bot-creation-flow` | Do not merge | Unconnected Studio conversation surface. Not required to stabilize current runtime. |
| 268 | `feat/proof-then-stop-policy` | Do not merge | Experimental scheduler policy, not connected to the current Mission runtime. |

## Highest-value missing work

`origin/codex/mission-evidence-loop` (`65c739255bd2e5db1fd942e5d648b4f891408940`) is based on current main (`behind=0`) and has no PR. It connects:

- signed gameplay observations
- Quality Director decisions
- revision-bound engineering retests
- Operator finish-guard / initial inspection

through the existing journal and Worker path. Capability map currently lists `gameplay-reality-feedback` as `not_connected`. This is the first integration candidate.

## Branch cleanup policy

1. Archive unique SHAs that are not integrated by recording them in this journal and, if needed, annotated tags.
2. Delete a remote branch only after its unique valuable work is integrated or the SHA is archived.
3. Keep at most three active development branches besides `main`.
4. Do not delete `main`.

## Rescued onto `cursor/consolidate-nyaninja-main-01f8`

- Cherry-picked `codex/mission-evidence-loop` (`65c73925`) onto current main. This connects signed gameplay observations, Quality Director, revision-bound retests and Operator finish-guard/initial inspection through the existing journal and Worker path.
- Semantically rescued remaining unique work from PR `#322`: ordinary turns now request `reasoningEffort: 'low'`; xAI streams emit one reasoning-progress event without exposing reasoning text. Current `COST_CEILING_EXCEEDED` owner answers, `sourcesReadFromReceipts`, mission budgets and later chat-policy routing were kept.
- Semantically rescued remaining unique work from PR `#336`: current Worker guidance strings moved into capability/workspace-scoped modules; science guidance still requires an explicit research request; protected read failures can expose public discovery candidates without granting private access; GitHub public-repository inspection is distinguished from private connector failure.
- Did not import PR `#322` ordinary-turn budget cuts (16 steps / 32 tools / 4 min) or PR `#336` capability-only science injection, because those would regress later main behavior.

## Progress log

- 2026-12-20 18:40 Europe/Stockholm: inventory started from `3021c980`.
- 2026-12-20 19:00 Europe/Stockholm: evidence-loop cherry-picked; focused and full unit tests passed.
- 2026-12-20 19:50 Europe/Stockholm: rescued `#322` reasoning/cost feedback and `#336` scoped guidance/public discovery. Local `npm test` 2396 pass / 7 skip / 0 fail; syntax 653 modules; Studio Chromium smokes passed; Web agent Chromium 74/74 twice; Mission game proof verified two Worker runs and three signed builds; Wrangler dry-run succeeded; repair acceptance and exp-001→chg-001 passed.
- 2026-12-20 19:57 Europe/Stockholm: Browser Game Proof suite passed locally, including readability, slot floor, slot webagent, moments, slot rounds, web design and Red→Blue ratchet (`eligible_for_tcb_review`).
- Next: commit, push, open one consolidation PR, wait for exact-head CI, merge, close superseded PRs, archive and delete redundant branches.
