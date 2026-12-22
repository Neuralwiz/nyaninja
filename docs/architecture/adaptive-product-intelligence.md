# Adaptive Product Intelligence

Historical deployment observation (2026-12-21): live on production Worker `nyaninja-repair-control` at commit `cb620c7f4dd286705e496be166674c3d33a77689`. `/health` reported that tag after the exact-head CI gate. This is not a current deployment attestation; recheck the deployed tag before using it as current status. The Chromium fixture proof remains separate from the live delegated measurement below.

NyaNinja still uses one Operator, one Mission, `project_build`, Browser Run, journal and evidence chain. Adaptive Product Intelligence replaces the notes-specific flow catalogue with a general understanding → invariant → experiment → observation → independent judgement path.

It is not a second agent, template engine, design scorer or project journal.

## What is connected

1. `workspace_analyze_product_experience` still inspects source. Source inspection is not flow proof.
2. `understandProduct` reads the owner goal, workspace source, optional experience profile and optional website map. It records purpose, routes, components, states, data models and API contracts as hypotheses.
3. `deriveProductInvariants` turns that understanding into testable invariants such as auth, session persistence, server persistence, user isolation, create/complete/filter/delete and responsive layout.
4. `planProductExperiments` selects only registered tools: `browser.observe`, `browser.interact`, `browser.reload`, `browser.viewport` and `http.request`. A model proposal cannot add a tool or drop required evidence.
5. `project_build` runs `src/adapters/browser/adaptive-product-probe.mjs`. For a server-backed product it prefers a reachable `http://preview.internal/` runtime started with `terminal_job`; otherwise it uses the signed artifact. The probe discovers live forms and APIs instead of requiring note selectors.
6. `judgeProductInvariants` stays fail-closed. Screenshot-only, build-only, persist-without-reload, stale digest, page errors, auth without a session, isolation without a second user, and a candidate-weakened approval contract cannot pass.
7. Unverified invariants become explicit knowledge gaps. Those gaps compile into existing Research Memory and are journaled as `product_knowledge_gap` receipts. The existing intelligence pulse can then wake a Research Frontier question, and `mission_intelligence_cycle` hydrates the same journal. A missing product observation stays `not_run` and becomes a method gap rather than a pass.
8. Verified or falsified strategies are stored through the existing Pattern Engine with a validity scope. Project Memory restores those scoped outcomes on a later Mission, and a negative result in the same scope blocks reuse.
9. `projectFeedback` still fences product evidence to the workspace revision. The Product Reality Loop self-attack, visual identity fingerprints and loop guard remain in force.

Missing, stale, screenshot-only or build-only evidence stays `not_run`, `partial` or `failed`. A numeric quality or health score is not produced.

## Reuse decisions

| Existing path | Decision |
|---|---|
| Product Reality Loop judge, self-attack, visual identity, revision fencing | Preserve. Adaptive judging extends the same fail-closed rules. |
| Product Genome / product-experience-intelligence / Website Intelligence | Reuse as understanding inputs. They remain projections, not a second store. |
| Adaptive experiment contract | Model proposals stay proposal-only and cannot change approval requirements. |
| Research Memory and Continuous Intelligence gaps | Unverified product functions become knowledge gaps and next-experiment candidates. |
| Pattern Evolution | Verified strategies are reusable only inside a declared scope; falsified strategies stay negative evidence. |
| Verifier ratchet | The adaptive judge must keep historical exploits and catch the notes-judge auth blindspot before it is treated as an upgrade. |
| Notes Product Reality Loop proof | Kept as regression evidence for the earlier vertical slice. |

## Proof

```bash
node --test test/adaptive-product-intelligence.test.mjs
node scripts/run-adaptive-product-intelligence-proof.mjs --chrome /usr/bin/google-chrome --out artifacts/adaptive-product-intelligence
```

The Chromium proof serves a fullstack Ateljé Tasks app with authentication, server persistence and isolated users. It injects controlled faults, observes them through the generic probe, repairs by replacing isolated source in a separate fixture tree, independently re-verifies, attacks the judge, ratchets the verifier and stores a scoped strategy.

That proof is fixture evidence. It is not a live Operator production run and not a deployment receipt.

## Historical live delegated measurement

On 2026-12-21 a fresh isolated project imported the flawed Ateljé Tasks fixture and a delegated grant with `chat`, `mission.read`, `credits.read` and `workspace.read` ran Mission `live-adaptive-atelje-tasks` against production `cb620c7f`. The grant token was not logged.

The first turn spent `$0.323049` and stopped with `COST_CEILING_EXCEEDED`. Replay chain integrity was `verified`. Observed tools included workspace analysis, reads of `server.mjs`, `public/index.html` and `public/app.js`, `terminal_job`, browser snapshot/act/devtools, and `terminal_exec`. One `browser_act` on `preview.internal` was blocked, then a later act succeeded. Workspace revision stayed `7`. Independent source read still found the injected auth, isolation, complete and delete faults. `project_build` and the Adaptive Product Intelligence probe did not run. Outcome verification stayed `not_run`.

A later grant message `fortsätt` spent another `$0.085318`, ran `workspace_analyze_product_experience`, and stopped again with `COST_CEILING_EXCEEDED` while `$0.591633` remained on the grant. Repair, rebuild, independent re-verification and reusable strategy storage stayed `not_run`. No false accept was recorded: the run never claimed a passed product.

That production stop was a reservation-fit failure, not an exhausted grant. Later steps reserved a conservative full-catalog request, recovered once, then aborted the retry when message text did not shrink even though a narrower repair catalog could still fit. The candidate fix keeps the USD 1 Mission/grant ceiling, fits the next request before the paid call, and leaves the live measurement above as evidence of the old production behavior until a new deploy.

## Boundaries

- Static artifact preview can observe client flows. Server persistence and isolation require a reachable same-origin API, such as the fixture server or `terminal_job` preview at `http://preview.internal/`. If that runtime is missing, those invariants stay `not_run`.
- A delegated grant cannot raise the Mission cost ceiling. The live repair measurement above stayed blocked before repair while grant budget remained; that is a reservation-fit defect on production `cb620c7f`, not permission to raise the ceiling.
- Production deploy still requires the exact-head CI gate. A local proof or a merged source change is not a live Worker version.
