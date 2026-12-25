# NyaNinja Capability Graph

> Current implementation map. Source baseline: mainline after PR #314, extended by the capability-graph foundation branch (2026-12-19). This document distinguishes source presence, runtime connection, test evidence and production deployment. It is not a deployment attestation.

## Purpose

NyaNinja should compose new work from verified capabilities rather than depend on a growing collection of hardcoded task workflows. The Capability Graph is the shared description of those capabilities and their typed data-flow connections.

It is deliberately **not** another agent, scheduler, journal, memory store or policy engine. It describes what can connect; the existing Operator, Mission Runtime, ToolRegistry, Policy, RunJournal, adapters and verifiers remain responsible for proposing, authorizing, executing and proving work.

## Executable foundation

- `src/core/capability-graph.mjs` defines `createCapabilityGraph()` and bounded `findCapabilityPaths()`.
- `src/core/runtime.mjs` exposes `runtime.getCapabilityGraph()` for the capabilities actually composed by the runtime.
- `test/capability-graph.test.mjs` covers typed ports, invalid edges, deterministic bounded path discovery, the feedback cycle and the runtime graph.

Every capability declares a stable ID/version, domain, purpose, typed input/output ports, independent maturity dimensions and source/test/CI/deployment evidence references. A connection must join an existing output port to an existing input port of the **same type**. Duplicate or dangling edges are rejected.

The graph is immutable, bounded, deterministic and content-digested. It reports required input ports that have no incoming connection, so a partially connected capability is visible before composition. Path discovery is bounded by hop, result and expansion limits, verifies the graph digest and avoids revisiting a node within one path.

Product operations such as candidate inspection, raster publication and render-evidence verification use the same typed ports and `analyzeCapabilityPrerequisites()` through `src/core/product-capability-prerequisites.mjs`. That product graph stays descriptive. The Operator still authorizes and executes tools, and a verifier is not treated as ready while its required published artifacts are missing.

## Current runtime graph

The base runtime declares ten capabilities and twelve typed connections. Game Missions with a signing coordinator and execution adapter add four connections between the Operator and game feedback.


| Capability | Domain | Inputs → outputs | Integration |
|---|---|---|---|
| `run-journal` | Perception / evidence | → journal entries | Connected |
| `cognitive-attention` | Cognition | journal entries → ranked attention | Connected |
| `mission-posture` | Readiness / protective response | ranked attention → posture + concurrency budget | Connected |
| `predictive-reality` | Reality | journal + attention + posture → PHANTOM/Shadow projection | Connected |
| `mission-task-scheduler` | Execution | concurrency budget → task outcomes | Connected |
| `agent-loop` | Execution / control | strategy decisions + predictive readiness → tool receipts | Connected |
| `progress-ledger` | Learning / feedback | tool receipts → progress transitions | Connected |
| `mission-inertia` | Adaptation | progress transitions → strategy decisions | Connected |
| `cognitive-skill-engine` | Cognition | journal entries → proven investigation skills | Connected; retrieval is reference-only |
| `gameplay-reality-feedback` | Game reality / quality | claim ledger + contract + bindings → quality decision | Connected in equipped game Missions |

### Chain A — sense, prepare and regulate execution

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

1. The canonical journal supplies receipts to attention ranking.
2. Attention signals feed the scoped readiness/posture controller.
3. Journal integrity, ranked attention and posture feed the predictive reality projection.
4. Posture supplies a concurrency ceiling to the existing Mission scheduler. The scheduler may reduce the committed plan's parallelism; it cannot increase it.
5. The runtime projects predictive readiness into the Operator before each model request and checks it again before new tool execution. Protective posture pauses dispatch. Cautious posture serializes reads. A failed check defers later mutations in the same response for replanning.
6. The graph describes these connections. Runtime methods perform the actual work.

### Chain B — detect stagnation and change strategy

```text
Agent Loop
   │ tool receipts
   v
Progress Ledger
   │ deterministic transitions
   v
Mission Inertia
   │ bounded strategy decisions
   └──────────────────────────> Agent Loop
```

The Agent Loop feeds current-step receipts into the Progress Ledger. The ledger distinguishes resolved, shifted, progressed, stagnated and regressed outcomes. Mission Inertia consumes those deterministic transitions and returns bounded probe, freeze/escalate or resume guidance to the same Agent Loop. Checkpoint state preserves continuity. This is a local strategy feedback cycle, not a system-wide stop and not a permission grant.

### Game feedback in the Worker

The Worker supplies the bound playtest ledger, restored contract and explicit objective bindings to `gameplay-reality-feedback`. A quality decision feeds the same Agent Loop. The same build also binds playtest and browser faults to the current source line and returns that observation on the next model call, together with any browser recovery step. Snapshot and action receipts keep bounded page-error text, prediction mismatch and black-frame flags so that chain can rebind them without a second observation store. The generic runtime keeps these ports unconnected. See [Proof-carrying games](proof-carrying-games.md) for the trust boundary and local browser proof.

Website and web-app turns use the same `project_build` and Agent Loop. After Browser Run inspects the signed artifact, the Worker runs the Product Reality Loop probe and returns `productReality` on that build receipt. `projectFeedback` treats a later workspace revision as stale product evidence. This path does not add a second capability graph, agent loop or quality score. See [Product Reality Loop](product-reality-loop.md).

## Maturity and safety rules

Maturity is multidimensional; never collapse it into one "ready" boolean:

- **Implementation:** `present`, `partial`, `absent`.
- **Integration:** `connected`, `partial`, `not_connected`.
- **Verification:** `passed`, `failed`, `not_run`, `unknown`.
- **Deployment:** `verified`, `unverified`, `not_deployed`, `not_applicable`.

A module can exist without being connected; a connected path can have tests without production deployment; a deployed component can still lack independent end-to-end proof. The current runtime declarations carry source/test references. Their deployment state remains `unverified`; the graph must not imply that the latest source is live in production.

The graph has descriptive authority only:
- It cannot register or authorize tools.
- It cannot change Policy, approval requirements or permissions.
- It cannot execute a path or create a Mission plan.
- A path is a candidate composition, not proof that the combined behavior is correct.
- `unknown` and `not_run` remain distinct from success.
- A source reference or unit test is not a substitute for end-to-end evidence.

## Broader capabilities to map next

The repository also contains project intelligence, browser perception, terminal/build execution, game asset inspection and production, gameplay probes, repair/evaluation, Mission memory, causal learning, specialist delegation and Runner Bridge modules. They should be added only after their actual runtime entry points, typed inputs/outputs and evidence paths have been traced. A file existing is not enough.

Priority connections:
1. Independently verify gameplay beyond the project’s own telemetry.
2. Connect project/browser observations to the same Mission/run evidence lifecycle.
3. Connect repair candidates to frozen baselines, holdout evaluation, approval and promotion receipts.
4. Connect specialist capabilities through explicit contracts and shared Mission/run correlation.
5. Prove Runner Bridge claim → immutable snapshot → execution → receipt → independent verification before calling it operational.

## Next composition boundary

The next stage is not to let the model execute arbitrary graph paths. Let the Operator propose candidate compositions from compatible capabilities, then validate them through existing boundaries:

1. Discover eligible capability declarations and current evidence.
2. Find typed paths and identify missing required inputs.
3. Ask the model to propose a composition only from declared capabilities.
4. Compile the proposal into the existing Mission task graph and ToolRegistry contract.
5. Apply Policy and approval checks independently of the model.
6. Execute through existing adapters and journal every result.
7. Verify the exact artifact/state with an independent verifier.
8. Update maturity only from explicit evidence, never from model confidence or activity alone.

This preserves flexible composition without hardcoding every workflow and without allowing the graph to become a new authority plane.
