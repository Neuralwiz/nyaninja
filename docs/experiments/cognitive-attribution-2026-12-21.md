# Cognitive Attribution, 2026-12-21

Deterministic measurement on the consolidation candidate. Live Delegated Intelligence stayed `not_run`. Retrieved context, journal integrity and a successful tool call are not counted as improved intelligence.

## What was measured

Same scripted comparable policy, separate missions, restart via Project Memory, unseen holdout, independent verification.

| Arm | Retrieved | Applied | Correct | Verified effect | Notes |
|---|---|---|---|---|---|
| Control holdout, no prior skill | no | no | no | no | Literal path miss |
| Treatment holdout after verified recovery | yes | yes | yes | yes | Content search after retrieval |
| Unseen `GET /api/credits` | yes | yes | yes | yes | Same recovered skill |
| Unrelated chat goal | no | no | no | no | Skill not retrieved |
| Retrieved, skill ignored | yes | no | no | no | Retrieval is not improvement |
| Negative transfer after fixture change | yes | yes | no | no | Applied skill worsened the checked outcome |
| Stale / re-verification | withheld | — | — | — | Retrieval stopped |

`npm run growth:proof` passed all eleven gates. `npm run flywheel:proof` passed all eight gates, including restart reuse and withheld worsened reuse after an applied empty search.

## Admission repairs

A guessed path in the final answer, a file listing, a failed read, or the later bind receipt cannot admit a skill. Only a successful current-invocation observation of the independently located implementation can bind the Operator result.

## Composition

The default flywheel still crystallizes one skill id, `skill-investigation-recovery`. A second independently verified recovery, admitted as `skill-content-search`, lets `composeSkills` build a reference-only pattern system. That system grants no permission. The agent retrieves proven skills only, so the candidate composition is not injected, and a restarted runtime does not keep it because candidate patterns are not written to Project Memory.

The comparison uses the same scripted model and the same tool registry. Admission routes were `GET /health` and `GET /api/credits`. Holdouts unseen at admission were `GET /v1/workspace` and `GET /v1/projects`. Every arm used 2 model calls and 1 tool call.

| Arm | Skills retrieved | Correct | Verified effect | Calls |
|---|---|---|---|---|
| Individual recovery skill | 1 | yes | yes | 2 model, 1 tool |
| Individual content-search skill | 1 | yes | yes | 2 model, 1 tool |
| Both proven skills | 2 | yes | yes | 2 model, 1 tool |

Measured improvement is false: each individual skill already generalized to both holdouts, and combining them did not change correctness or cost. On a fixture that no longer contains the holdout route, the combined skills were retrieved and applied, the answer was wrong, negative transfer was true, and verified effect was false. When the model ignored the retrieved skills, the answer was wrong and verified effect stayed false. Live Delegated Intelligence stayed `not_run`. Production health at the measurement was `2a81f8ca9e70dffae89cef5ca356ef077d39266d`.

## Live and cost

No live model call was made in this measurement. `XAI_API_KEY`, `OPENAI_API_KEY` and a delegated grant were unset. Historical live costs remain in `docs/experiments/verified-experience/`. Production health during the flywheel proof still reported `f219fcf97a71348776d363a3112405d2c7dc0b1a`. A later `/health` check at 21:57 Europe/Stockholm reported `f201f61f32f67da1075ef678cf1ce2e02a23f6cc`.
