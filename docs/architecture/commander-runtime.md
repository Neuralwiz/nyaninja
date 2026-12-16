# Commander Runtime — execution contract

## Current status

The deterministic Mission task-graph kernel, trusted Bot Profile resolution, durable task store, task dispatcher and independent-verification gate are implemented. The chat path is conditionally connected through the existing Operator runtime: when the project is durable/owner-authorized and the required capability, tool and verifier configuration is present, the Worker exposes `mission_commit_plan` and `mission_execute_committed`. This is not an unconditional production capability; missing bindings keep the tools unavailable or block execution.

The standalone `POST /v1/projects/{projectId}/missions/{missionId}/execution` control route records the Mission lifecycle transition. It is not itself a task dispatcher.

## Ownership

The Commander remains the only user-facing Operator. A Mission owns one immutable plan digest, one Mission event stream and one authoritative project/policy context. Specialist workers are bounded execution identities, not new Operators and not independent long-term journal owners.

The existing `mission-state.mjs` reducer remains the lifecycle authority. `durable-object-mission-store.mjs` persists Mission events and projections in the existing per-project SQLite Durable Object. RunJournal and Proof Protocol remain the execution-evidence authority. No second Mission engine, scheduler service, journal or credential vault is introduced.

## Plan contract

A `nyaninja/mission-plan/v1` plan contains Mission/project identity, a maximum parallelism (1–4), and at most 24 tasks. Each task pins an exact registered capability ID/version, bounded context, output schema, dependencies, requested permissions and risk class. A task may also pin an exact Bot Profile ID/version.

Compilation is deterministic and fail-closed:
- duplicate IDs, unknown dependencies, self-edges and cycles are rejected;
- capability and Bot Profile versions must exist in trusted configuration/registry;
- requested permissions must be subsets of registered capability and Bot Profile permissions;
- task risk cannot exceed either trusted risk ceiling;
- write-risk Bot tasks must use the isolated task-snapshot workspace path;
- external actions require owner approval;
- the normalized plan receives a SHA-256 digest.

The plan is an execution request, not an authorization source. A model cannot register capabilities, raise risk ceilings, select arbitrary tool names or grant itself permissions.

## Execution path

```text
owner goal
  -> Operator plan proposal
  -> trusted Mission plan compilation and immutable digest
  -> SubNinja read-only preflight/challenge where configured
  -> task readiness and concurrency budget
  -> authorization and approval check
  -> atomic durable task claim
  -> exact trusted ToolRegistry / Runner binding
  -> bounded execution and result digest
  -> independent read-only verifier
  -> durable task settlement
  -> verified dependency handoff
  -> Mission/RunJournal projection and owner-facing result
```

The scheduler validates the compiled plan before reading task state. Durable task claims enforce task identity and parallelism. Expired claims or ambiguous executor outcomes become unknown/reconciliation states; they are not permission to replay. A dependency unlocks only after the exact result has independently passed verification.

The Operator runtime uses the Mission dispatcher when a trusted ToolRegistry is supplied. The dispatcher resolves the exact Bot Profile and capability versions, maps capabilities to operator-owned tool bindings, validates tool arguments and approval, and invokes the existing task/workspace/Runner adapters. The scheduler records bounded task transitions into the existing RunJournal. It does not create an alternate evidence chain.

## Bot Profile lifecycle

Bot Profiles are versioned task-worker contracts, not free-running agents. The project-owned Durable Object Bot Registry supports owner-authorized registration of a new immutable version and retirement of the active version. A committed Mission pins its assigned profile version and relevant capability/executor/verifier digests. Editing a profile or binding cannot silently change the authority of an already committed Mission.

The profile registry is distinct from the deployment configuration needed to make a profile executable. A profile is not Ready until its exact capability, executor, independent verifier, availability and workspace constraints resolve in the current runtime. See [Operational self-model and specialist bots](operational-self-model-and-bots.md).

## Deliberate non-claims

The code-level chat dispatch path does not prove that production has every Bot Profile, capability, tool and verifier binding configured. Nor does a green unit suite prove a live autonomous task has completed and passed verification.

Separate operational gates remain:
- live production round-trip for a committed multi-task Mission with at least one assigned Bot Profile;
- production provisioning and health of any independent Runner process used by a capability;
- end-to-end proof of task-event projection, pause/stop/recovery across Worker restarts;
- complete owner-facing Bot Studio, rich handoff/activity UX and per-bot budget controls;
- routines/schedules and notification delivery;
- promotion, rollback and deployment remain owner-controlled.

Do not describe a profile as an always-on independent computer, a durable bot conversation or an autonomous routine unless those capabilities have separately been implemented and proven.

## Next integration gate

Run one controlled canary through the deployed Worker using a non-destructive read-only Bot Profile: register/version the profile, verify readiness, commit a plan, dispatch a task, inspect its durable claim and RunJournal receipts, run the independent verifier, and confirm the exact verified result is visible through Mission progress. Then test missing verifier, retired profile, timeout/unknown, duplicate execution and Worker restart cases. Only after that should write-risk Bot Profiles or user-facing autonomy be enabled.
