# Smallest non-game Mission acceptance (#59)

Status: acceptance contract defined; live ordinary-chat run `not_run`  
Date: 2026-12-25 (Europe/Stockholm)  
Inspected baseline: `main` `9a847af7b2243bb71e72d51c21915ccba9e69953`  
Issue: [#59](https://github.com/Neuralwiz/nyaninja/issues/59)

This is the smallest controlled acceptance for one non-game Mission. It does not authorize a paid production Mission, writeback publication or deploy.

## Owner request

Exact request:

> Repair the library so add(2, 2) returns 4 and the unit test passes.

The request is non-game, owner-grounded and small enough to bind one requirement to one committed task.

## Required chain

The same `projectId` + `missionId` must survive:

1. Ordinary Studio/`/api/chat` owner message, not a pre-seeded Mission fixture
2. `project_register_requirements` with source digest of the exact request
3. `mission_commit_plan` mapping `add-returns-four` to at least one task; unknown or omitted mappings rejected
4. Execution through the existing Operator / Commander path
5. Independent task verification
6. Journal-bound requirement evidence
7. `mission_requirement_status` and authenticated Mission API agree
8. Studio proof projection agrees with that API

Alarm-driven resume (#134) is a separate acceptance. This #59 slice may pause for an owner continuation message if alarm resume is still unbound.

## What counts as passed

All of the following must be present and bound:

- requirement contract digest and source digest of the owner request
- compiled `planDigest`
- task result digest
- artifact digest
- independent evaluator digest
- RunJournal chain `verified`
- requirement projection status `verified` only after those bindings exist

## What is not passed

- model prose, a green unit test in this repository, or `mission:acceptance` fixture success
- task `completed` without independent verification
- passed evidence for a different artifact, evaluator, plan or Mission
- missing, truncated, failed, unknown or `not_run` evidence
- Studio green while the authenticated API is not `verified`

Missing evidence stays `not_run` or `needs_human`.

## Current local proof

`evaluateMissionIntegrityInvariants` and `runReliabilityLaboratory` prove the fail-closed checks for this request shape in process. They are not the live #59 acceptance.
