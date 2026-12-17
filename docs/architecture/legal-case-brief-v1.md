# Evidence-linked Swedish case brief projection

Status: deterministic projection contract, built over the existing Life Admin case assessment.

## Purpose

`src/core/legal-case-brief.mjs` turns an existing immutable `nyaninja/legal-case-assessment/v1` aggregate into a readable brief. It does not create a case store, persist a second evidence graph, retrieve legal sources, interpret law, calculate deadlines, execute work or dispatch external actions.

## Projection sections

- What happened: date-ordered events linked to known fact IDs. Events are labelled evidence-backed only when all referenced facts are source facts or externally verified.
- Verified facts versus interpretations/unknowns: separate lists; model interpretations are never presented as verified facts.
- Authority/insurer claims: each claim must link to case facts.
- Rights and duties: digest-verified legal propositions with status, confidence, conditions, exceptions, counterarguments and unknowns.
- Missing evidence and next actions: explicit user-facing follow-up material.
- Deadlines: only copied as verified from a decision review that already satisfies its exact rule-source and trigger-fact contract. Unverified/not-stated remains so.
- Sources: exact captured source metadata, version, locator and URI.

## Integrity rules

The brief requires a complete one-to-one projection of the assessment's source, fact, proposition and decision-review references. It verifies source and proposition digests, fact classifications/provenance and case membership. Timeline events and authority claims cannot introduce unknown fact IDs. A verified deadline must point to a fact in the same case and a rule source in the same decision review. Any mismatch fails closed.

The brief digest covers the complete projection. The brief is immutable and contains references/summaries for presentation; the existing assessment remains the authoritative evidence graph.

## Synthetic first vertical

Tests exercise the same projection contract with synthetic Försäkringskassan-style social-insurance and Kronofogden-style debt-enforcement cases. These are structural fixtures, not legal conclusions about either authority. Receipt-date uncertainty must remain visible and cannot become a calculated appeal deadline.

## Non-goals

No real personal data, live connector access, production dispatch, autonomous representation or legal outcome guarantees. Real casework requires authorized source ingestion, source/version verification, privacy controls, and the existing exact-payload owner approval gate for any external action.
