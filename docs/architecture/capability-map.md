# NyaNinja Capability Graph

> Current implementation map. Source baseline: mainline after PR #314 (2026-12-19). This document distinguishes source presence, runtime connection, test evidence and production deployment. It is not a deployment attestation.

## Purpose

NyaNinja should become capable of composing new work from verified capabilities rather than relying on a growing collection of hardcoded task workflows. The Capability Graph is the shared description of those capabilities and their typed data-flow connections.

It is deliberately **not** another agent, scheduler, journal, memory store or policy engine. It describes what can connect; the existing Operator, Mission Runtime, ToolRegistry, Policy, RunJournal, adapters and verifiers remain responsible for proposing, authorizing, executing and proving work.

## Executable foundation

- `src/core/capability-graph.mjs` defines `createCapabilityGraph()` and `findCapabilityPaths()`.
- `src/core/runtime.mjs` exposes `runtime.getCapabilityGraph()` for the capabilities actually composed by the runtime.
- `test/capability-graph.test.mjs` covers typed ports, invalid edges, deterministic bounded path discovery and runtime wiring.

Every capability declares:
- Stable ID and semantic version.
- Domain and human-readable purpose.
- Typed input and output ports.
- Independent maturity dimensions: implementation, integration, verification and deployment.
- Source/test/CI/deployment evidence references.

Every connection must join an existing output port to an existing input port of the **same type**. Duplicate or dangling edges are rejected. The graph is immutable, bounded, deterministic and content-digested. Path discovery is bounded by hop and result limits.

Maturity is intentionally multidimensional. A module can exist without being connected; a connected path can have tests without production deployment; a deployed component can still lack independent end-to-end proof. Never collapse these states into a single "ready" boolean.

## Current runtime chain

The runtime currently declares five connected capabilities and six typed connections:

| Capability | Domain | Inputs → outputs | Evidence |
|---|---|---|---|
| `run-journal` | Perception / evidence | → journal entries | `src/core/journal.mjs`; `test/mission-causal-journal.test.mjs` |
| `cognitive-attention` | Cognition | journal entries → ranked attention | `src/core/cognitive-attention.mjs`; `test/cognitive-attention.test.mjs` |
| `mission-posture` | Readiness / protective response | ranked attention → posture + concurrency budget | `src/core/mission-posture-controller.mjs`; `test/mission-posture-controller.test.mjs` |
| `predictive-reality` | Reality / reconciliation | journal + attention + posture → PHANTOM/Shadow projection | `src/reality/predictive-reality-loop.mjs`; `test/predictive-reality-loop.test.mjs`; `test/runtime-predictive-reality.test.mjs` |
| `mission-task-scheduler` | Execution | concurrency budget → task outcomes | `src/core/mission-task-scheduler.mjs`; `test/runtime-mission-posture.test.mjs` |

The connected flow is:

```text
RunJournal ───────────────┐
   │                      │
   v                      v
Cognitive Attention ───> Predictive Reality (PHANTOM + Shadow)
   │                      ^
   v                      │
Mission Posture ──────────┘
   │
   v
Mission Task Scheduler
```

More precisely:
1. The canonical journal supplies receipts to attention ranking.
2. Attention signals feed the scoped readiness/posture controller.
3. Journal integrity, ranked attention and posture feed the predictive reality projection.
4. Posture supplies a concurrency ceiling to the existing Mission scheduler. The scheduler may reduce the committed plan's parallelism; it cannot increase it.
5. The graph itself only describes and queries these connections. Runtime methods perform the actual work.

The PHANTOM projection is explicitly journal-only. It does not claim independent external-world verification. Shadow preparations are advisory and bounded. Neither component grants permissions or executes a proposed action.

## Maturity and safety rules

The graph records four independent dimensions:

- **Implementation:** `present`, `partial`, `absent`.
- **Integration:** `connected`, `partial`, `not_connected`.
- **Verification:** `passed`, `failed`, `not_run`, `unknown`.
- **Deployment:** `verified`, `unverified`, `not_deployed`, `not_applicable`.

The current five runtime declarations have source and test references and are connected in the runtime. Their deployment state remains `unverified`; the graph must not be used to imply that the latest source is live in production.

The graph has descriptive authority only:
- It cannot register or authorize tools.
- It cannot change Policy, approval requirements or permissions.
- It cannot execute a path or create a Mission plan.
- A path is a candidate composition, not proof that the combined behavior is correct.
- `unknown` and `not_run` remain distinct from success.
- A source reference or unit test is not a substitute for end-to-end evidence.

## What is deliberately not claimed yet

The broader system already contains project intelligence, browser perception, terminal/build execution, game asset inspection and production, gameplay probes, repair/evaluation, progress feedback, Mission memory, causal learning, specialist delegation and Runner Bridge modules. They are not all represented as connected nodes here.

They should be added only after their actual runtime entry points, typed inputs/outputs and evidence paths have been traced. A file existing is not enough. In particular:
- Progress Ledger and Mission Inertia need a clearly described connection to strategy revision and recovery outcomes.
- Browser/game observations need to connect to artifact-bound claims and independent verification without treating screenshots as universal proof.
- Repair candidates need to connect to frozen baselines, holdout evaluation, approval and promotion receipts.
- Specialist capabilities need explicit contracts and shared Mission/run correlation rather than separate competing state.
- Runner Bridge must remain deployment-unverified until a real claim → execution → receipt → independent verification cycle is proven.

## Next composition boundary

The next stage is not to let the model execute arbitrary graph paths. It is to let the Operator propose a candidate composition from compatible capabilities, then validate it through the existing boundaries:

1. Discover eligible capability declarations and current evidence.
2. Find typed paths and identify missing required inputs.
3. Ask the model to propose a composition only from those declared capabilities.
4. Compile the proposal into the existing Mission task graph and ToolRegistry contract.
5. Apply Policy and approval checks independently of the model.
6. Execute through existing adapters and journal every result.
7. Verify the exact artifact/state with an independent verifier.
8. Update capability maturity only from explicit evidence; never from model confidence or activity alone.

This preserves flexible composition without hardcoding every workflow and without allowing the graph to become a new authority plane.
