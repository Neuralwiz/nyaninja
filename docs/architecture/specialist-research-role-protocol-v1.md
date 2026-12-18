# Specialist Research Role Protocol v1

> This document defines role isolation and information boundaries only. The executable call sequence is documented in [Executable Specialist Research Cycle v1](executable-specialist-research-cycle-v1.md), and the wider research-loop contract is in [Autonomous Research Loop v1](autonomous-research-loop-v1.md). All roles execute within the existing Mission; this is not a separate agent runtime.

The role protocol defines a staged research workflow inside the existing Mission. It is an information-boundary contract, not an independent agent runtime.

## Roles

1. **Hypothesis scout A** independently proposes explanations, predictions, falsifiers, assumptions and evidence references.
2. **Hypothesis scout B** receives the same question, evidence and constraints but cannot see scout A's output.
3. **Adversarial reviewer** starts only after both scout submissions exist and tries to falsify every hypothesis with counterexamples, confounders and discriminating tests.
4. **Experiment designer** uses the competing hypotheses, adversarial challenges, unresolved knowledge gaps and declared budget to propose bounded tests.
5. **Independent verifier** recomputes predeclared numeric criteria from source-linked observations and must preserve unknowns.
6. **Memory curator** receives verified receipts, prior memory and explicit gaps; it cannot treat unverified role claims as evidence.

## Independence and ordering

The two scouts have identical input categories and explicit hidden-input boundaries. They do not see each other's outputs. The adversarial role depends on both scouts; the designer depends on the review; verification depends on execution; memory depends on verification. This prevents the desired conclusion or another role's preferred explanation from leaking into the independent hypothesis stage.

## Runtime status

`mission_research_role_protocol` currently compiles and journals these role briefs and their dependencies. It does **not yet launch six separate model sessions**. The next implementation step is to connect the protocol to the existing Mission model adapter with per-role context isolation, bounded calls, budget reservation, cancellation and per-role receipts. Until that is done, the system must not claim that multiple independent agents actually ran.

## Safety and evidence

Role outputs are proposals. They become research-plan inputs only after validation. External data, physical tests and paid model calls remain approval- and budget-gated. The protocol does not authorize actions or promote generated hypotheses into evidence.
