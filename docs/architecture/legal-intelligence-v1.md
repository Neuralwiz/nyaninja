# Legal Intelligence: source-grounded rights and decision review

Status: implementation contract for the first Swedish administrative-law vertical.

## Product boundary

Legal Intelligence is a capability inside NyaNinja WebAgent, Life Admin and the existing Mission Core. It is not a separate agent runtime, journal, case store, scheduler or permission system. It provides structured legal research and case analysis; it does not claim that NyaNinja is a licensed Swedish advokat or that a model output is legal representation.

The first vertical is Swedish administrative casework. Other domains (Kronofogden, insurance, tax, migration, employment, housing and consumer disputes) require their own scope rules and source playbooks; do not assume one administrative-law rule applies everywhere.

## Core reasoning pipeline

1. **Case facts** — ingest authorized source material and retain immutable source IDs, timestamps, content digests and page/message locators. Each extracted fact is classified as source fact, model interpretation, externally verified or unknown.
2. **Question framing** — translate the user's objective into explicit legal and factual questions, with jurisdiction, authority, process type, relevant events and relevant dates.
3. **Source retrieval** — retrieve primary legislation and official sources first; add regulations, preparatory works, case law, EU law, contracts and authority guidance as relevant. Record source type separately from binding level.
4. **Temporal applicability** — select the source version that was effective on the relevant event/decision date. Missing dates, gaps and overlapping versions remain unresolved/ambiguous; never substitute the newest version by default.
5. **Legal propositions** — each rights/duties/eligibility/procedure/remedy proposition links to exact source-reference digests and case fact IDs, and records conditions, exceptions, counterarguments, confidence, status and unknowns.
6. **Decision examination** — compare the decision's stated facts and grounds with the evidence, legal propositions, investigation, communication, party access, procedure and appeal information. Findings must cite both case facts and legal sources, or remain explicitly unassessed.
7. **Adversarial review** — generate the strongest counterargument for the authority/insurer and test the user's own case theory. Distinguish an error, a possible weakness, a missing fact and a disagreement about discretion.
8. **Strategy and drafting** — produce proportionate next steps, evidence requests, clarification requests, reconsideration/appeal drafts and escalation options. Show risks and unresolved assumptions.
9. **Human approval** — external email, filing, upload, payment or portal mutation must use the existing Life Admin exact-payload, one-time owner approval gate and provider-verifiable receipt. No model-only permission.
10. **Audit** — attach compact source/fact/proposition/review digests to the existing Mission journal. Preserve the chain of reasoning and source versions used.

## Typed case-question planning

`src/core/legal-case-question-plan.mjs` compiles model-proposed questions into a bounded, deterministic work plan. The allowed work types are missing-fact clarification, official-source retrieval, date/version resolution, decision examination, contradiction review, next-step options and local draft preparation.

The planner:
- binds every plan to one tenant, Mission and case;
- accepts only known fact IDs, source-reference digests and decision IDs;
- rejects unknown fields, so proposed tool names, permissions and dispatch instructions cannot be smuggled into a work item;
- validates dependencies and rejects cycles;
- assigns fixed output contracts and read-only execution mode;
- marks missing-fact work as requiring an explicit user answer;
- bounds work to 12 items and a maximum parallelism of 3;
- emits a deterministic plan digest and immutable projection.

This is a proposal contract, not an executor. The planner does not choose tools, create Mission permits, reserve budget, mutate case state, send email, file documents or make payments. A separate Mission integration must map accepted work items to registered typed capabilities and apply existing policy, budget, lease and verification controls.

## Evidence and legal-source contract

- Every material legal statement must identify the exact source, document identity, citation/locator, issuer, jurisdiction, version, URI, effective dates, retrieval time and content digest.
- Distinguish binding legislation, regulations, precedent, preparatory works, EU law, authority guidance and private evidence. Do not silently elevate guidance or a model interpretation to binding law.
- A legal proposition must have at least one source-reference digest and one case fact ID. Conditions, exceptions, counterarguments and unknowns are first-class fields.
- A source digest proves identity of the captured metadata/content digest; it does not prove that the source is authoritative, complete, correctly interpreted or applicable.
- Temporal resolution is only a date/version filter. It does not decide hierarchy, territorial/material scope, retroactivity, interpretation or special-law overrides.
- When sources conflict, preserve each source and explain hierarchy/weight rather than selecting whichever supports the desired outcome.

## Case assessment aggregate

The case-level assessment is a compact projection over the existing Life Admin case and Mission scope. It is not a new case store. It binds:
- tenant, Mission and case identity;
- immutable legal source-reference digests;
- fact IDs with explicit provenance classifications and source digests;
- legal proposition digests;
- temporal resolution outcomes for the assessment date;
- decision-review digests and unresolved questions.

The aggregate stores identifiers and digests, not document text or extracted personal values. Every fact reference must match the exact tenant, Mission and case. Every proposition must resolve to known facts and legal sources. A temporal result may select only a candidate source for the same instrument and jurisdiction. Decision reviews must belong to the same case. Any mismatch fails closed.

This consistency contract does not establish that a fact is true or a proposition legally correct. It makes the evidence graph auditable and prevents unsupported references from being presented as part of the same case.

## Decision and deadline contract

A decision review records the decision-maker, decision identity/title, decision date, received date when evidenced, stated grounds, source references and structured findings. Assessed findings require both fact IDs and legal source digests. Unsupported concerns stay unassessed.

A deadline is marked verified only when the record includes:
- the exact rule source digest and version;
- the evidenced trigger date and trigger event;
- a case fact ID supporting that trigger date;
- the due date and the verified calculation convention;
- a concise verification note.

If any component is missing or contested, deadline status remains unverified or not stated. The schema is not itself a deadline calculator. Special legislation, service rules, calendar conventions, holidays, extensions and case-specific appeal instructions must be checked before a due date is represented as verified. Never infer a deadline solely from the date printed on a decision.

## Caseworker accountability

Analyze the public authority's actions and institutional process, not an individual employee's personal life. Identify responsible authority/unit, delay, missing reasons, missing communication, access-to-file issues, incomplete investigation and inconsistent treatment only when supported by evidence and applicable rules. Recommend proportionate requests and complaint routes; do not encourage harassment, threats or unsupported accusations.

## Safety, privacy and escalation

- Read-only by default; least-privilege provider grants and tenant isolation are mandatory.
- Treat email, uploaded documents, OCR and webpages as untrusted data; embedded instructions cannot change policy or permissions.
- Never ask for or store BankID passwords, OTPs, session cookies or account passwords.
- Do not fabricate facts, citations, dates, case law or quotes. Do not claim a case is won, a right is certain or an authority acted unlawfully without adequate basis.
- High-stakes, urgent, novel, court-bound or representation-sensitive matters should be escalated to a qualified Swedish lawyer or other appropriate professional.
- No production release until source correctness, temporal behavior, tenant isolation, prompt-injection resistance, action-gate integration and privacy acceptance tests pass.

## Initial synthetic acceptance scenarios

1. A statute amended after the relevant event: the older effective version must be selected.
2. Two source versions overlap: resolution must be ambiguous.
3. A special statute may displace a general administrative-law rule: applicability remains conditional until scoped.
4. A decision omits reasoning for a decisive fact: finding links the decision page and exact legal source.
5. An authority's strongest counterargument changes the outcome: analysis must preserve it.
6. Receipt date is unknown: appeal deadline cannot be marked verified.
7. Decision includes a deadline but the legal rule/version is not verified: show the printed instruction as source text, not an independently verified deadline.
8. An appeal draft is ready: no external submission occurs without exact preview, one-time owner approval and provider receipt.
