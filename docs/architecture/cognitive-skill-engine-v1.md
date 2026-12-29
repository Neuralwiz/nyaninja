# Cognitive Skill Engine v1

Status: implemented as a typed investigation-skill projection over the existing Pattern Engine, RunJournal, Prediction Calibration and Active Experiment Selection. Not a second Operator, journal, memory store or intelligence runtime.

## Purpose

Turn independently verified investigation experience into reusable, typed strategies. A skill declares preconditions, observable effects, cost profile, evidence requirements, validity scope and falsification conditions. Unverified experience stays a hypothesis.

## Loop

The existing Operator and Mission runtime remain the only execution path:

`journal receipts → evidence layers → experience consolidation → Pattern Engine primitives/patterns/systems/meta-patterns → independent skill admission → Project Memory persistence → later runtime restore → applicability check → Operator retrieval as untrusted reference → observation selection → independent verification`

Capability Graph describes the connection. Product Genome remains a read-only product projection. Causal Learning still admits only matched holdout experiments. Counterexample Minimizer remains the failure-reduction tool. Mission Intelligence Cycle and Evolution Cycle still evaluate research and isolated candidates; they do not promote skills or code.

Adaptive Tool Ordering reuses this same skill admission path. A verified ranking algorithm is stored as a `tool_ordering_algorithm` skill with identity, version, source digest, parent lineage, applicability, benchmark evidence, limitations and a baseline recovery path. Admission records a journal-bound `cognition.skill_verified` proof so the Pattern Engine can mark the backing patterns `proven_in_scope`. That proof must name the same skill hash as the skill record that owns the pattern and scope. Production `rankMissionTools` stays the default. The admitted algorithm changes tool order only when isolated candidate activation is on and applicability holds. Frozen evaluation rules and holdouts live in `benchmarks/adaptive-tool-ordering/frozen-evaluation.json`. Synthetic fixture scores are not production measurements.

## Evidence layers

These stay separate:

1. Journal integrity
2. Provenance of cited receipts
3. Semantic support for the concrete claim
4. Causal evidence
5. Generalization

`friction-observation.mjs` may mark a citation `verified_against_journal` when a failed receipt matches. That proves provenance only. The claim remains a hypothesis, `workMethod` stays false, and a mismatched claim such as “GET /health is broken” citing `GITHUB_RATE_LIMITED` is semantically unsupported. An external observation never becomes an authoritative work method by citing a real error.

## Trust boundary

- Skills cannot grant permission, change approval, raise budget or rewrite their frozen verification requirements.
- Pattern Engine `proven_in_scope` still requires an independent proof adapter.
- Operator runtime skill admission fails closed until an independent verifier is injected. A caller-supplied verification object is not proof.
- Friction-only experience cannot crystallize a skill.
- Retrieved skills are untrusted reference data in the Operator loop.
- Crystallization resolves cited receipts against the authoritative journal. Hash-shaped caller input is not provenance.
- A skill is retrieved only while its backing patterns remain supported or proven. Falsified, superseded or deprecated patterns retire the skill from reuse.
- Proven skills persist through existing Project Memory. Restart restores them only inside the same project and tenant scope.

## Lifecycle

Each skill carries version identity, evidence, validity scope, preconditions, cost profile, observable effects, dependencies, falsification conditions and verified history. Applicability requires matching tenant, domain and preconditions. Missing backing proof requires re-verification. A later independent failure retires or supersedes the skill so a false experience cannot spread.

## Runtime wiring and proof boundary

`src/runner/runtime-factory.mjs` injects `createIndependentSkillVerifier` from `src/reality/cognitive-flywheel.mjs` unless a trusted verifier is supplied. The factory hydrates the journal before use and restores scoped Pattern Engine and Cognitive Skill Engine records when project memory is available. The workspace observer is conditional on coordinator read/list methods; live fetching is a separate optional dependency. This source wiring does not prove that every chat session has durable memory, that a skill was admitted, or that reuse improves cost or accuracy.

`npm run skill:proof` runs a deterministic baseline-versus-candidate investigation against this repository’s real source and, when reachable, live `/health`. It also restarts a new runtime from Project Memory and checks that the same controlled model sees the restored skill. That is not live-model autonomy and not evidence of production deployment of the skill engine. Live Delegated Intelligence measurement stays `not_run` without an owner project key or grant.

The later prediction-to-reuse feedback chain is documented in [Cognitive Flywheel v1](cognitive-flywheel-v1.md).

## Replay and applicability

Operator rebuilds the two reference blocks after checkpoint restore. Project Memory
does not render their titles a second time as generic advice. Contradictory local
outcomes take precedence over cached positive records. A restored skill must match
the project, tenant, immutable body, independent verification history and proof
digest. The Operator still requires a trusted verifier for admission.

Static source investigation checks the result digest and target, then re-reads
the selected source line and compares text and search digest. It recognizes
simple declarations and explicit same-line conjunctive route guards. Delegated
handlers and dynamic dispatch need further evidence. A different method in the
same file cannot prove a route. These checks do not prove runtime behavior.
