# Cognitive Skill Engine v1

Status: implemented as a typed investigation-skill projection over the existing Pattern Engine, RunJournal, Prediction Calibration and Active Experiment Selection. Not a second Operator, journal, memory store or intelligence runtime.

## Purpose

Turn independently verified investigation experience into reusable, typed strategies. A skill declares preconditions, observable effects, cost profile, evidence requirements, validity scope and falsification conditions. Unverified experience stays a hypothesis.

## Loop

The existing Operator and Mission runtime remain the only execution path:

`journal receipts → evidence layers → experience consolidation → Pattern Engine primitives/patterns/systems/meta-patterns → independent skill admission → later Operator retrieval as untrusted reference → observation selection → independent verification`

Capability Graph describes the connection. Product Genome remains a read-only product projection. Causal Learning still admits only matched holdout experiments. Counterexample Minimizer remains the failure-reduction tool. Mission Intelligence Cycle and Evolution Cycle still evaluate research and isolated candidates; they do not promote skills or code.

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

## Current proof boundary

`npm run skill:proof` runs a deterministic baseline-versus-candidate investigation against this repository’s real source and, when reachable, live `/health`. That is not live-model autonomy and not a production deployment of the skill engine. Live Delegated Intelligence measurement stays `not_run` without an owner project key or grant.
