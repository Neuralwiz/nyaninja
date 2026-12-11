# Pattern Evolution Engine

The Pattern Evolution Engine is a core NyaNinja capability. It converts observations into falsifiable, composable technical patterns and evolves them only through evidence-backed outcomes.

## Ownership and integration

- The Operator remains the only mission, project and run owner.
- Pattern records append to the existing RunJournal; there is no second journal or task engine.
- The Operator may retrieve evidence-backed patterns as bounded reference context. Retrieved text is explicitly untrusted data and never grants authority or changes policy.
- Specialist/SubNinja workers are stateless challengers. They receive a bounded pattern snapshot and return counterexamples, weaknesses or alternatives. Their receipts are written to the same journal; they do not own projects, memory or execution permissions.

## Evolution model

Observation → primitive/pattern → composed pattern system → meta-pattern.

Cards retain purpose, mechanism, invariants, preconditions, target engine, applicability, falsification test, blast radius, tradeoffs, source observations and parent lineage. Relationships are append-only: derived_from, supersedes, contradicts, supports, duplicates and deprecated_by.

A new composition is always a candidate. It does not inherit proof from its parents. A pattern becomes proven_in_scope only with an explicit scope, passed verification, independent verifier and evidence references. Proof is scoped: success in one engine or environment does not establish universal validity.

Outcomes are appended; prior outcomes and patterns are never overwritten or deleted. Falsified and inconclusive patterns remain available for audit but are excluded from trusted retrieval by default.

## SubNinja boundary

createSubNinjaBridge accepts specialist adapters with a challenge method. The bridge is read-only and bounded to four specialists by default. It records completed, failed and unknown challenge results in the shared journal. A specialist cannot execute tools, change tests, edit patterns, approve a candidate or promote code through this interface.

This is an integration seam, not a claim that a live SubNinja model/provider is connected. Real adapters must be separately authorized and tested before use.

## Current limitations

- The current RunJournal default store is in-memory. Durable persistence requires the future Operator storage adapter.
- Pattern creation, composition, lineage, outcome gates, retrieval and specialist challenge contracts are implemented as a testable core slice.
- No automatic background ingestion of chat exports, code repositories, browser evidence or live model-generated abstraction is claimed yet. Those producers must be connected as explicit adapters and must preserve source provenance.
- Pattern Engine never changes verifier rules, security policy, acceptance tests or release authorization.


## Active learning loop

- The repair agent can emit source-bound observations for every candidate evaluation into the shared Pattern Engine. These observations record what actually happened but are not proof and do not automatically create trusted patterns.
- The discovery adapter can abstract selected observations into structured candidate cards, attach lineage, and invoke SubNinja challengers.
- The abstraction model and specialist responses are untrusted proposals. They cannot inherit parent proof, modify evaluators, or mark a candidate proven.
- An independent verifier adapter must validate evidence references, scope and verifier identity before the Pattern Engine accepts a proven_in_scope outcome. Without that adapter, proof promotion is rejected.
- The current implementation exposes the discovery and evidence-verification seams; live model/provider wiring and durable persistence remain separate integration work.


## Runtime composition

The core runtime factory composes Operator, Pattern Engine, repair observation capture and SubNinja challenge adapters around one RunJournal. The factory makes the shared-journal boundary explicit; callers provide real model, executor, specialist and independent proof-verification adapters. The default journal store remains in-memory until the durable Operator storage adapter is connected.


## Cross-mission Pattern Twin (Sovereign-derived, integrated)

Sovereign's diary, shadow-evolution and golden-scorecard discipline is applied to the existing Pattern Engine without importing its chess-specific motor model. Project runtimes now restore scoped pattern cards and their latest outcomes from the existing Durable Object Project Memory. When a pattern receives a new outcome, the trusted runtime refreshes its typed memory record with the exact source RunJournal receipt identity.

Only supported or independently proven patterns are eligible for normal retrieval. Falsified, inconclusive, superseded and deprecated outcomes remain inspectable but are not injected as trusted reference context. A new project run must restore the exact tenant/project-scoped card; a digest or a candidate's own assertion is never enough to claim proof. The project-memory metadata is written only through the trusted runtime path; the ordinary agent memory tool cannot forge it.

This is the durable knowledge half of the Twin: the current run's journal remains the detailed event ledger, while Project Memory is the cross-run index. Candidate creation and specialist challenges remain per-run unless independently promoted by an outcome. No second journal, scheduler or memory database is introduced.
