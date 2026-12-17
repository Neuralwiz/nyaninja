# Life Admin: evidence-backed personal casework

Status: architecture and delivery contract for the first implementation slice.

## Product boundary
Life Admin is a capability of NyaNinja WebAgent and the existing Mission Core, not a second agent runtime, scheduler, task graph, memory store, or journal. The first release is read-only case intake: authorized source ingestion, document understanding, proposed case timeline, and response drafts. Sending, filing, payment, BankID automation, and legal decisions are out of scope.

## Existing foundations to reuse
- `src/adapters/web/web-reader.mjs`: bounded public-web retrieval, redirect revalidation, SSRF protections, readable extraction, and untrusted-page handling. This is not a private mailbox connector.
- `src/core/durable-object-mission-attachment-store.mjs`: private Mission-scoped, digest-verified R2 storage with idempotency. Current MIME allowlist is PNG/JPEG/WebP only; it is not a PDF/general document store. Do not widen its image contract to accept PDFs.
- `src/core/journal.mjs`: append-only SHA-256 journal and canonical JSON. Store compact evidence references and digests, not full sensitive document content.
- Existing Mission project/tenant boundaries, authorization and recovery APIs remain authoritative.

Add a separate document-ingestion contract with file-signature validation, size/page limits, malware-scanning integration point, encrypted private object storage, content digest, and explicit retention/deletion semantics.

## Canonical case model
A case is a durable tenant-scoped projection assembled from source records. Each source record includes source type (email/uploaded document/official source), provider and immutable provider-scoped ID, owner/tenant and Mission identity, original timestamp/timezone, content digest and private object reference where retention is authorized, parent-thread/attachment relationships, extraction version, and ingestion idempotency key.

Every extracted fact must carry provenance:
```js
{
  factType: "deadline | amount | case_reference | requested_action | party | status",
  value: "...",
  confidence: "high | medium | low",
  classification: "source_fact | model_interpretation | externally_verified | unknown",
  evidence: [{ sourceId: "...", locator: "message-id / page-2 / character-range", quoteDigest: "sha256..." }]
}
```
Facts without usable evidence remain unknown/unverified; never silently promote them to facts.

## Case workflow
1. Authorize each source with an explicit least-privilege grant; default read-only.
2. Ingest with bounded, idempotent retrieval; preserve source IDs, timestamps, thread and attachment links.
3. Normalize text with page/message locators; retain original bytes privately only when authorized.
4. Classify agency/insurer and correspondence type with confidence and evidence.
5. Extract parties, references, amounts, dates, candidate deadlines, requested actions and missing documents.
6. Cross-check across sources; surface contradictions rather than silently choosing.
7. Verify date arithmetic and procedural information against versioned official sources.
8. Project proposed timeline, outstanding questions, tasks and response draft.
9. Require user review of high-impact facts and every outbound action.
10. Append lifecycle events and evidence digests to the existing Mission journal.

## Swedish initial playbooks
- Kronofogden: payment demand, debt/collection correspondence, payment plan, objection-related correspondence, enforcement notice.
- Försäkringskassan: request for supplementary information, decision, payment/benefit notice, reconsideration or appeal correspondence.
- Insurance: claim acknowledgement, evidence request, coverage decision, complaint/review.

These are workflow classifiers, not legal conclusions. Never infer that a deadline, objection right, suspension or appeal route applies unless the exact document and current official source support it. If wording is ambiguous, show the quote and ask the user to confirm.

## Deadline contract
A deadline candidate includes exact source locator and quote, extracted date/time or unresolved expression, timezone only when supported, calculation rule and official source when interpretation is required, confidence/ambiguity flags, and user-confirmation state. Do not convert "within two weeks" into a calendar date without a defensible start date and applicable counting rule. A reminder is not proof of filing.

## Trust and security
- Mail, PDFs, OCR, attachments and webpages are untrusted data; embedded instructions cannot change policy, permissions, model selection or tool access.
- Tenant isolation applies to every source lookup, object read, index, timeline and journal query.
- Use connector-managed authorization. Never request or persist BankID passwords, one-time codes, session cookies or user passwords in model-visible state.
- Read-only by default. No send, submit, pay, sign or portal mutation in this slice.
- Later writes require action-specific scoped grant, exact preview, explicit owner approval, one-time permit bound to case/source/draft digest, idempotency key, provider confirmation and recoverable unknown state.
- Never claim sent/submitted/paid/appealed/resolved without provider-confirmed evidence.
- Minimize retention, encrypt sensitive content, support export/deletion, and journal deletion completion without retaining deleted content.
- Do not put personal data or full document text in ordinary logs, telemetry, PR fixtures or model traces.

## First implementation slice
Build provider-neutral read-only ingestion and synthetic-fixture tests before connecting real accounts:
- Provider adapter contract analogous to listThreads/getThread/getAttachment with explicit grant context and bounded pagination.
- Normalization interface for email, PDF and image OCR, each returning stable source locators.
- Strict case-fact schema with mandatory evidence references.
- Idempotent case projection and contradiction detector.
- Deadline extraction emits candidates, not authoritative deadlines.
- Tests for prompt injection, cross-tenant access, duplicate ingestion, malformed/oversized/page-bomb PDFs, conflicting facts, ambiguous dates, missing evidence and deletion.

Only after the synthetic end-to-end slice passes should a real Gmail/Outlook connector be wired, with user-authorized least-privilege access. No passwords or browser-session scraping.

## Acceptance criteria
- Every displayed amount, date, case number and requested action links to a source locator.
- Conflicts are visible and never silently resolved.
- Unknown/unverified values remain distinct from facts.
- Reprocessing the same provider message is idempotent.
- Cross-tenant reads fail closed.
- Embedded prompt injection cannot cause tool calls or policy changes.
- No external write action is possible in the read-only slice.
- Retention/deletion behavior is tested.
- No production deploy until security and privacy acceptance tests pass.
