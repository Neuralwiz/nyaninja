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
- After a run, chat returns `nyaninja/coworker-evaluation/v1`. Independent verification remains `not_run` unless a bound verifier receipt exists. Compact verification fields are stored on `mission.assistant_response` so Studio restore stays honest.
- Studio reports a tool-using `completed` turn as unverified unless `outcomeVerification` is `passed`.
- If the previous turn repeated identical failed actions, the next substantial turn receives that observation and is told to change strategy.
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
- After Runner settlement, the project coordinator alarm may wake the existing chat host for an owner-authorized Mission continuation. The host still rechecks the grant, plan digest and run fence. Unbound production Mission DAG verifiers remain a separate gap.
