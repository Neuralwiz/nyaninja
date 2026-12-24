# Co-worker intelligence v1

Status: implemented as projections over the existing Mission, Operator, journal and verification path. Not a second agent, scheduler or memory store.

## Purpose

Give the existing chat Operator a job model, three operating modes and an evaluation record that separates claims from verified results.

## Runtime wiring

- `recordChatMission` keeps the requested `missionId`. A terminal Mission fails closed with `MISSION_NOT_ACTIVE` instead of minting a new identity.
- On `mission.understanding_started`, chat stores a deterministic `nyaninja/work-understanding/v1` projection derived from the owner goal. No extra model call is made.
- Substantial turns inject that projection into the Operator system context. Simple conversation stays on the cheap path.
- After a run, chat returns `nyaninja/coworker-evaluation/v1`. Independent verification remains `not_run` unless a bound verifier receipt exists.
- Deterministic `/health` observation answers only explicit version-tag questions. A later `/health` follow-up that asks about `ok` or another field stays on the Operator path.
- If source inspection was attempted and the source remains unread, chat downgrades `completed` to `completed_with_caveat`.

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
- Alarm auto-resume (#134) and unbound production Mission DAG verifiers remain separate gaps.
