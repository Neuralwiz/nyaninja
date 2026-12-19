# Shared System Context Packet

The Operator already derives an operational self-model from trusted runtime objects. The
Capability Graph now supplies a single source for the structural, flow, capability and
integrity views attached to that model.

## One source, four projections

`buildSystemContextPacket()` accepts the runtime's immutable Capability Graph and emits:

- **Structure Map** — capability identity, domain, implementation state and source references.
- **Flow Map** — typed producer/consumer edges and their declared evidence.
- **Capability Map** — purpose, ports, maturity and evidence references.
- **Integrity Map** — missing required inputs, isolated capabilities, unverified capabilities
  and deployment states.

All four views are derived from the same graph digest. They are not independent registries,
inventories or mutable databases.

## Runtime delivery

The runtime injects this packet into the existing
`NYANINJA OPERATIONAL SELF-MODEL` system message before model requests, including subsequent decisions and answer repair. The packet
is bounded to 24 capabilities and 48 connections. An explicit focus list can select a
capability and its adjacent connections, with explicit focus retained before optional neighbors when truncated; without a focus list the current runtime overview
is supplied.

The `observationPriorities` projection ranks declared structural gaps using failed verification,
downstream reach and missing required inputs, with deterministic tie-breaking. It can expose gaps outside the focused view. Its authority is descriptive only and its runtime impact remains `not_verified`. It is not a prediction, a repair authorization or proof of a fault in production.

The packet is descriptive context only. It cannot execute a capability, authorize a tool,
change permissions, approve a Mission, or upgrade evidence maturity. Existing Policy,
ToolRegistry, Mission Runtime, RunJournal and independent verifiers remain authoritative.

## Evidence semantics

A source reference means that a source location was declared for the capability. It does
not prove a live runtime connection. Typed graph edges describe the currently registered
composition and retain their evidence labels. Verification and deployment maturity remain
separate dimensions. In particular, a passing unit test does not imply a production deploy.

## Current limitations and next work

- The Capability Graph remains a manually declared runtime composition. The separate
  project source map now discovers bounded, digest-checked lexical module imports when
  `game_inspect_project` is invoked; it is not yet a repository-wide call/data-flow graph.
- Structure and flow coverage is still limited to declared capabilities and static import
  candidates. Runtime reachability, function calls and producer/consumer data-flow remain
  unproven.
- The current packet reaches the main Operator's model context through the existing
  self-model. Specialist-specific context projection and task-derived focus selection
  remain follow-up integration work.
- The packet does not infer a connection from naming similarity or model judgement.

The next discovery stage should add configuration-aware import resolution and connect
test evidence to source modules, then propose reviewed graph updates without upgrading
static candidates into runtime-verified edges.
