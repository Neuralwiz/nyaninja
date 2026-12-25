# Co-worker intelligence v1

Status: implemented as projections over the existing Mission, Operator, journal and verification path. Not a second agent, scheduler or memory store.

## Purpose

Give the existing chat Operator a job model, three operating modes and an evaluation record that separates claims from verified results.

## Runtime wiring

- `recordChatMission` keeps the requested `missionId`. A terminal Mission fails closed with `MISSION_NOT_ACTIVE` instead of minting a new identity.
- On `mission.understanding_started`, chat stores a deterministic `nyaninja/work-understanding/v1` projection derived from the owner goal. No extra model call is made.
- Each later turn recomputes understanding from the original goal plus the current message. A follow-up can fill a gap; it cannot invent a missing target.
- If the current assignment is still underspecified, chat asks one clarification question and does not open a model call.
- Substantial turns inject that projection into the Operator system context. Simple conversation stays on the cheap path.
- After a run, chat returns `nyaninja/coworker-evaluation/v1`. Independent verification remains `not_run` unless a bound verifier receipt exists. Compact verification fields, the turn reason, and a compact `projectOutcome` are stored on `mission.assistant_response` so Studio restore stays honest.
- Failed, cancelled and blocked turns persist the same owner-facing delivery text that the live SSE `done` event sends, including cost-ceiling and runtime-budget pauses. The Mission reducer accepts `failed` and `cancelled` on `mission.assistant_response` so that delivery survives Studio restore.
- A persisted pause (`COST_CEILING_EXCEEDED`, `RUN_TIME_BUDGET`, `MODEL_TIMEOUT`, `STEP_BUDGET`, `TOOL_CALL_BUDGET`) stays bound to the original `runId`. Studio restore exposes that run as pending, and the same owner message or an explicit continue resumes it. A different task cannot silently start a new run while the pause is unresolved.
- Chat delivery keeps the agent-loop receipt list and adds bound `mission.task_completed` / `mission.task_reverified` / `kind: verification` receipts written to the live journal. Independent verification remains `not_run` unless those bound verifier receipts exist.
- Studio reports a finished turn as `Verifierat klart` only when `outcomeVerification` is `passed` and `receiptCount` is greater than 0. Missing evidence, `receiptCount: 0`, or `not_run` stays `Klart men inte oberoende verifierat`. Substantial engineering without passed independent verification is delivered as `completed_unverified`. Restore uses the same verdict fields as the live SSE `done` event, including `deliveryStatus`, `outcomeVerification` and build/playtest outcome.
- `completed` with `outcomeVerification: not_run` can still leave the agent loop after a final model answer, an evidence-completion answer, a DAG task whose verifier returned `not_run`, or ordinary chat tools that never entered the Mission DAG. Informational chat keeps delivery `completed`. Substantial engineering, repository work, or a committed Mission execution is delivered as `completed_unverified`. A later workspace change revalidates stored task results; Studio restore and Mission progress then fail closed instead of keeping the previous pass.
- An owner-authorized host continuation rechecks the grant, plan digest and run fence, then executes remaining committed tasks through the Commander bridge. It does not replay chat, retain the project key, or re-execute already verified tasks.
- Chat history activity is bound to the interrupted run when recovery is pending, otherwise to the last answered run.
- If the previous turn repeated identical failed actions, the next substantial turn receives that observation and tool ranking treats the next action as `change_strategy` unless reconciliation is required.
- Verified experience lessons admit their bound source-run tool receipts only after the journal hash, project identity, consolidation receipt and independent verification digest still match. Those receipts change next-tool ranking on the real `/api/chat` path. Lesson text alone does not.
- Two consecutive failures of the same tool select `change_strategy` unless a higher-priority reconcile or engineering diagnosis already applies. A failed check after a patch still diagnoses the refuted repair.
- Deterministic `/health` observation answers only explicit version-tag questions. A later `/health` follow-up that asks about `ok` or another field stays on the Operator path.
- If source inspection was attempted and the source remains unread, chat downgrades `completed` to `completed_with_caveat`. Diagnose-only receipts caveat a turn only when source inspection was requested.

## Operating modes

The same Operator runs as:

- `coworker` — default for substantial assignments
- `candidate` — evaluation assignments; credit requires evidence, not prose
- `apprentice` — unfamiliar tasks; knowledge gaps stay explicit
- `conversation` — greetings and ordinary questions

Modes change understanding and evaluation. They do not create another executor.

## Evaluation boundary

The evaluation record preserves:

1. claims in the assistant answer
2. attempted tool actions
3. successful observations
4. independent verification

A completed model turn is not outcome proof. Weighted scores are omitted unless a task supplies explicit weights. Holdout benchmark rubrics are not included in the agent-visible brief.

Creative/3D benchmark E stays paused under the engineering-core focus.

## Limitations

- Production still runs the previously deployed Worker until this change is released through the guarded path.
- Live delegated grants in this environment can expire independently of the owner project key.
- Alarm auto-resume (#134) can wake a committed Mission without chat replay in source. Live Worker resume remains `not_run`. Ordinary interrupted turns still pause until the owner continues.
- Reviewed production Mission DAG verifiers bind when the project is durable and owned. Ordinary chat tools that never enter that DAG still leave independent verification `not_run`.
- After Runner settlement, the project coordinator alarm may wake the existing chat host for an owner-authorized Mission continuation. The host still rechecks the grant, plan digest and run fence, then runs the committed DAG without replaying chat. That wake does not resume ordinary chat turns.
