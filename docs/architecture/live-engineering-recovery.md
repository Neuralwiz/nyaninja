# Live Engineering: model reliability and recovery

## Problem observed

A durable chat Mission can successfully load its workspace and complete a first tool call, then spend several minutes waiting for a later model response. The xAI Responses adapter already receives provider lifecycle events, but it emitted `model_progress` while the Worker activity mapper listened for `agent.model_progress`. That naming mismatch hid useful provider activity from Studio. A timeout then retried the same message array up to the general model retry limit, even though a timeout is a different recovery condition from a rate limit or transient network error.

## Changes in this slice

- Normalize provider progress events at the agent boundary. Provider lifecycle events become `agent.model_progress`; text deltas become a non-content `agent.model_output_progress` signal. The UI never receives private reasoning text.
- Emit a bounded 15-second `agent.model_waiting` heartbeat while a model request is pending. It is activity telemetry, not evidence that the model has made semantic progress.
- Give `MODEL_TIMEOUT` its own retry budget (`maxModelTimeoutRetries`, default 1) instead of consuming the generic transient retry count.
- On the single timeout recovery attempt, add an explicit compact continuation instruction: re-evaluate the current supplied conversation and completed tool outputs, take one concrete next step, and do not repeat completed actions.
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

The design direction is a quiet, premium engineering timeline: one active step with elapsed time and a compact progress rail; completed steps collapse into a readable receipt history; warnings identify the recovery action; failed verification stays visibly distinct from successful execution. Keep the actual game preview as the visual centre when an artifact exists. Do not turn the chat into a noisy terminal or claim that a spinner proves progress.

## Remaining work

This slice improves observability and timeout recovery but does not guarantee xAI availability. The next vertical slice should connect the existing game-oriented tools and proof components to a single project lifecycle: workspace understanding, bounded implementation, build, captured artifact, artifact-bound Browser Run, game-specific interaction tests, repair and evidence-gated promotion. The current separate Playwright exploit/repair proof is not a substitute for verifying a user's generated game.
