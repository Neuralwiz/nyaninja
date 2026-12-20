# Live Engineering: model reliability and recovery

## Problem observed

A durable chat Mission can successfully load its workspace and complete a first tool call, then spend several minutes waiting for a later model response. The xAI Responses adapter already receives provider lifecycle events, but it emitted `model_progress` while the Worker activity mapper listened for `agent.model_progress`. That naming mismatch hid useful provider activity from Studio. A timeout then retried the same message array up to the general model retry limit, even though a timeout is a different recovery condition from a rate limit or transient network error.

## Changes in this slice

- Normalize provider progress events at the agent boundary. Provider lifecycle events become `agent.model_progress`; text deltas become a non-content `agent.model_output_progress` signal. The UI never receives private reasoning text.
- Keep elapsed-time heartbeats out of the Mission activity journal. Transport heartbeats may keep the SSE connection alive, but the agent loop no longer emits a new `agent.model_waiting` event every 15 seconds.
- Give `MODEL_TIMEOUT` its own retry budget (`maxModelTimeoutRetries`, production chat policy 1) instead of consuming the generic transient retry count. Production chat uses a 180-second model window and a 600-second total run budget.
- On the single timeout recovery attempt, preserve the current message/tool-receipt context and explicitly treat existing durable receipts as authoritative. Never assume that no earlier tool call was accepted; never repeat an acknowledged action.
- Report the actual timeout retry limit to Studio so its counter is truthful.

## Safety and recovery invariants

- A model timeout is not a tool execution. No model-proposed tool call is executed until a complete response is received and validated.
- Completed tool actions remain governed by the existing durable idempotency store. A replay uses the stored output; an expired in-progress lease remains `unknown` and is not blindly re-executed.
- The original Mission and run ID remain authoritative during resume. This change does not create another journal, memory store, agent identity, or execution engine.
- Provider progress and waiting heartbeats are activity only. They are never promoted to build, test, browser, gameplay, or deployment evidence.
- The project memory retrieval path remains the existing per-project Mission journal and workspace manifest. An empty prior-session count is a truthful result for that retrieval window, not a reason to synthesize memory.

## Studio experience

The Live Engineering feed should distinguish:
1. model started,
2. provider activity observed,
3. model still waiting (elapsed time),
4. timeout recovery started,
5. model response received,
6. tool execution and its receipt,
7. build, artifact, browser and gameplay verification.

The implementation uses a quiet, premium engineering timeline: one collapsed summary row shows the current meaningful action; the model lifecycle is coalesced by its streamed phase key, and expanded details show only meaningful activity receipts. Elapsed-time heartbeats are not rendered or persisted as activity. Completed work, warnings and failures remain distinct. Keep the actual game preview as the visual centre when an artifact exists. Do not turn the chat into a noisy terminal or claim that a spinner proves progress.

## Remaining work

This slice improves observability and timeout recovery but does not guarantee xAI availability. The next vertical slice should connect the existing game-oriented tools and proof components to a single project lifecycle: workspace understanding, bounded implementation, build, captured artifact, artifact-bound Browser Run, game-specific interaction tests, repair and evidence-gated promotion. The current separate Playwright exploit/repair proof is not a substitute for verifying a user's generated game.

## Persistent project checks

On an existing project the Operator can start with one authorized, budgeted
read through the normal dispatcher. It selects the joined project map for
repository debugging and the game inspector for game continuation. A checkpoint
with tool work already recorded skips this step. No model call is charged for
selecting the read.

The Worker projects the current revision, failed check, baseline status and next
action from the run journal on each model call. It uses the same projection at
the finish guard and at settlement. A successful tool transport with a failing
exit cannot supply a successful plan reference. An unchanged failed check leads
to diagnosis. A source change calls for retesting. An ambiguous write requires
reconciliation. The terminal adapter scopes replay for exact common test
commands to workspace revision and retains the original replay rules for other
shell commands. Only complete, non-mutating exports in the project root count
as command evidence. Changes to recognized test and configuration files make
a comparison inconclusive. This does not certify test coverage, isolation of
every possible test dependency, artifact delivery or independent verification.

The Worker integration test uses a deterministic Responses adapter, real
workspace and lease stores over in-memory storage, and a network-isolated
Bubblewrap process. It exercises a failing assertion, a CAS repair, premature
finish, and an identical test invocation on the changed revision.
