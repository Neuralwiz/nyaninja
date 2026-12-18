# Evidence Ledger v1

Status: **implemented as an append adapter over the existing RunJournal; in-memory persistence only**.

## Purpose

Evidence Ledger adds typed, digest-bound evidence records to the existing append-only run journal. It does not create a second journal, event store, database, or independent sequence allocator.

Each evidence record binds:
- run, project and optional mission identity;
- evidence kind and explicit status (passed, failed, not_run, unknown, needs_human);
- subject identity;
- optional source, artifact, evaluator and environment SHA-256 digests;
- references to related receipts or artifacts.

## Integrity and authenticity

The existing RunJournal SHA-256 chain provides tamper detection for stored receipt content when the journal is verified. Optional HMAC-SHA256 signs the canonical evidence envelope using a caller-supplied key of at least 32 bytes. Verification requires the corresponding key and can enforce a key ID.

HMAC proves that a party with access to the shared key created the MAC. It does not provide non-repudiation or identify an individual signer. Key custody, rotation, revocation and Cloudflare/KMS integration are not implemented here.

Unsigned records remain explicitly unsigned. A missing verification key yields unverified, never authenticated.

## Credibility boundaries

The verifier reports integrity and shared-key MAC status separately. Validity remains not_established and sufficiency remains not_assessed: a valid hash or MAC does not prove that a test was correct, a simulation represented reality, or evidence was sufficient for promotion.

## Deliberate exclusions

- No second MMR or WAL: the existing run journal is the source of truth for this first vertical slice.
- No automatic key derivation/ratchet: production key lifecycle needs a managed secret/KMS boundary and recovery design.
- No encryption of payloads: sensitive payloads should not be copied into evidence records; store references/commitments instead.
- No durable Cloudflare adapter yet: the current journal store remains in-memory/test-oriented.
- No release gate integration yet: evidence records are not yet authorization to deploy or promote.

## API

createEvidenceLedger({ journal, signingKey, keyId }) appends through an existing RunJournal.

verifyEvidenceJournal(journal, { verificationKey, expectedKeyId }) checks the journal chain and then verifies evidence MACs. A successful result explicitly leaves semantic validity and sufficiency unestablished.


## Runner-to-Mission evidence identity

Runner task settlement is projected into the existing append-only Mission event stream as
`mission.task_activity`. A successful Runner settlement now carries a deterministic
`runner_ev_<sha256>` evidence identifier under
`nyaninja/runner-mission-evidence/v1`. Its identity binds the project, Mission, run,
compiled plan digest, task and claim, Runner job, source commit, Runner payload digest,
result and signed receipt digests, artifact digest, declared evaluator identity and verifier evidence,
and the exact Mission run fence (attempt and generation).

The Mission reducer recomputes this identifier from the event payload and rejects
mismatches. It also requires the fence to match the Mission and run and validates
attestation digests when attestation is required. This makes the Mission event a
stable, hash-chained reference to the Runner's own signed receipt and independent
verification evidence; it does not replace or duplicate the Runner receipt, RunJournal,
or Evidence Ledger. The lifecycle flushes the Runner outbox before projecting a task settlement. If the matching terminal `mission.runner_activity` receipt is not yet durable, settlement projection is deferred and the cursor remains pinned; the settlement event therefore follows its source activity in Mission sequence order. Settlement uses a schema-versioned Mission event idempotency key, so deployments that
upgrade the evidence contract can append the richer evidence once without conflicting
with a legacy settlement event. Retries within the same schema remain idempotent through
the existing reconciliation cursor and Mission event store.
