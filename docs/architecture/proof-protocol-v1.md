# NyaNinja Proof Protocol v1

Status: replay-capable implementation; live clean-machine end-to-end verification is still pending. Offline inspection and signed bundle construction are implemented. The CLI can replay the pinned route-segment proof through the existing Bubblewrap verifier and Git CAS rollback path.

## Trust model

A proof bundle is untrusted input. Hashes prove byte identity and linkage, not correctness. A bundle cannot nominate its own trusted evaluator, verifier, public key, policy, or execution environment.

Trust comes only from a local trust configuration supplied separately from the bundle:

```json
{
  "schema": "nyaninja/trust-config/v1",
  "signatureKeys": {
    "release-key-2026": "-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----"
  },
  "evaluators": {
    "route-segment-hidden-holdout-v1": "<locally pinned evaluator SHA-256>"
  },
  "verifiers": {
    "nyaninja-independent-repair-verifier/v1": "<locally pinned verifier SHA-256>"
  }
}
```

Keep private signing keys outside the repository and outside proof archives. Use Ed25519 detached signatures over the 32-byte root digest. HMAC remains suitable for internal journal authentication but is not a portable third-party trust mechanism.

### CI trust-root requirements

The clean-machine workflow must not generate a key and immediately trust that same key. A complete CI verification requires all of these independently configured GitHub values:

- Secret `NYANINJA_PROOF_SIGNING_PRIVATE_KEY`.
- Variable `NYANINJA_PROOF_SIGNING_KEY_ID`.
- Variable `NYANINJA_PROOF_TRUSTED_PUBLIC_KEY` containing the out-of-band pinned Ed25519 public key PEM.
- Variable `NYANINJA_PROOF_TRUSTED_EVALUATOR_SHA256`.
- Variable `NYANINJA_PROOF_TRUSTED_VERIFIER_SHA256`.

The producer job signs the bundle with the configured private key. The clean-machine verifier receives only the separately pinned public key plus evaluator and verifier digest pins; it never receives the private signing key and never signs its own input. It recomputes evaluator and verifier source digests before constructing the local trust configuration. Missing signing material or trust roots produces an explicit `INCOMPLETE` receipt and a failed proof job, not a green verification result. A same-run generated key or same-run digest is never promoted into an external trust anchor.

## Bundle layout

A v1 self-repair bundle contains:

- `bundle.manifest.json` — root digest, explicit capsule lineage, signature key ID and payload digest map.
- `bundle.signature` — detached Ed25519 signature over the root digest.
- `self-repair-candidate.json` — model-generated candidate, base/final Change Capsules, repair loop and verifier identity.
- `self-repair-verification.json` — independent verifier receipt.
- `self-repair-promotion-rollback.json` — Git CAS and rollback receipt.
- `repair-episodes.json` — complete repair episode payloads, not only their digests.
- `run-journal.json` — exported append-only journal entries, including the repair-episode and repair-loop receipts.
- `verifier-manifest.json` — evaluator and independent verifier IDs/digests.
- `source/baseline.txt` and `source/candidate.txt` — exact source snapshots used by this proof.

The manifest lists every payload except the manifest and detached signature. Unlisted, missing, duplicate, or extra payloads are rejected. An unsigned export may be produced for diagnostics when signing material is unavailable, but it has an empty signature and can never pass local signature trust or return `VERIFIED`. The explicit `--unsigned` option always forces this state, even if only part of the signing configuration is present.

### Explicit capsule lineage

`bundle.manifest.json` has a root-bound `lineage` object:

- `baseCapsuleSha256` must equal the final repair attempt's immutable capsule A digest.
- `finalCapsuleSha256` must equal the final capsule B digest in the candidate proof.
- `repairEpisodeSha256s` lists the episode digest for each attempt, in attempt order.
- Every attempt must have a non-empty `repairEpisodeId`, a valid non-null `repairEpisodeSha256`, and `episodeJournalStatus: "recorded"`. Missing episode bindings are invalid; null placeholders are not accepted in a complete proof bundle.

The verifier independently reconstructs capsule A by removing the `repairLoop` projection from capsule B and recomputing its digest; the reconstructed bytes must equal the attempt's stored base capsule. It checks that each episode payload hashes to its declared `repairEpisodeSha256`, references the correct base capsule, and has a matching `repair_episode` journal receipt. It checks the exported journal's entry count and terminal hash, and verifies that the `repair_loop` receipt binds base capsule A in its final attempt and final capsule B in its output. The receipt pointer in the candidate proof must match the journal entry's sequence and hash. The base capsule is reconstructed from final capsule B with the `repairLoop` projection removed and must hash back to A.

The producer exports the full episode payload and journal so a third party can recompute these links. A digest without its payload is insufficient for a complete portable proof.

## Root manifest

Each manifest entry binds a normalized relative path, byte length, and SHA-256. Entries are sorted lexicographically. `rootSha256` is SHA-256 over canonical JSON of the manifest with `rootSha256` omitted. The `signature` metadata (algorithm and key ID), lineage, source commit, and every payload digest are inside that root hash.

The detached signature signs the raw 32-byte root digest. The public key is resolved only from the caller's local trust configuration. A public key or key ID inside the bundle cannot establish trust.

## Archive safety — before parsing the manifest

The ZIP reader validates the complete archive in memory before exposing any file contents. It does not extract untrusted paths to disk. It fails closed on:

- absolute paths, `..`, empty path segments, backslashes, drive/ADS syntax, control characters, non-canonical Unicode, Windows device names, trailing dots/spaces;
- exact or case-folded duplicate paths;
- symlinks, directories, and special files;
- encrypted, multi-disk, ZIP64, unknown compression, unsupported flags, extra metadata and archive prefix/trailing data;
- local-header/central-directory mismatches, overlapping/gapped records, malformed data descriptors, CRC mismatches and invalid deflate streams;
- more than 64 files, archives over 32 MiB, a file over 8 MiB, total expanded content over 32 MiB, path depth over 8, or compression ratio over 100:1.

Only stored and deflate ZIP entries are accepted. These bounds are enforced before JSON parsing and before any candidate code can run.

## Offline inspection and replay

### Phase A — inspect / crypto-check

Offline inspection validates archive structure, manifest root hash, exact payload set, payload lengths/digests, Ed25519 signature against a locally trusted key, evaluator and verifier pins, candidate/receipt hashes, Change Capsule lineage, repair episode hashes, and the complete exported journal chain.

Inspection does not execute candidate code and does not prove that the patch is correct. `--phase inspect` and `--inspect-only` therefore return `INCOMPLETE` with exit code 4, even when all offline checks pass.

### Phase B — replay

Replay is a separate required phase and must reuse the existing Bubblewrap executor, not a second sandbox implementation. It must:

1. Reproduce the original exploit against the bound baseline.
2. Apply the exact patch to the exact baseline.
3. Run the locally pinned evaluator twice in independent fresh workspaces.
4. Exercise and reject the specified regression mutant.
5. Verify exact rollback against a complete bounded file manifest.

The replay adapter invokes the existing independent verifier, which reproduces the baseline exploit, reverses the exact patch to construct a regression mutant, evaluates that mutant, then evaluates the candidate twice in separate fresh Bubblewrap workspaces and requires deterministic matching summaries. The CLI then reruns the temporary Git CAS promotion and exact rollback, and verifies that the local checkout returns to the bound source commit with a clean worktree. The CLI requires a clean checkout at the exact source commit; it will not reset a dirty or mismatched user checkout.

## CLI and exit codes

```sh
node scripts/nyaninja-verify.mjs proof-bundle.zip --trust-config ./nyaninja.trust.json --phase inspect --write-inspect-receipt ./inspect.json --json
node scripts/nyaninja-verify.mjs proof-bundle.zip --trust-config ./nyaninja.trust.json --phase replay --inspect-receipt ./inspect.json
node scripts/nyaninja-verify.mjs proof-bundle.zip --trust-config ./nyaninja.trust.json
node scripts/sign-proof-bundle.mjs --in proof-bundle.unsigned.zip --out proof-bundle.zip --private-key ./proof-private.pem --key-id release-key-2026
```

Exit codes:

| Code | Verdict | Meaning |
|---:|---|---|
| 0 | `VERIFIED` | Reserved for complete inspect + replay success; not emitted by the current staged implementation |
| 2 | `INVALID` | Corrupt archive, malformed manifest, payload/hash/linkage failure |
| 3 | `UNTRUSTED_EVALUATOR` | Evaluator digest is not locally pinned |
| 4 | `INCOMPLETE` | Inspect-only, replay not run, or required evidence unavailable |
| 5 | `FAILED` | A required replay assertion failed |
| 6 | `UNTRUSTED_SIGNATURE` | Unknown signature key, invalid/missing Ed25519 signature, or trust config unavailable |
| 7 | `UNSUPPORTED` | Unsupported schema, archive, or runtime contract |
| 8 | `UNTRUSTED_VERIFIER` | Verifier digest is not locally pinned |

Only `VERIFIED` may exit 0. `INSPECTED` is a diagnostic stage result, never the final verdict.

## Implementation status

Implemented in this stage:

- bounded in-memory ZIP reader and deterministic ZIP writer;
- fail-closed archive checks before manifest parsing;
- root manifest and payload digest validation;
- detached Ed25519 signing with externally supplied private key and local public-key trust;
- local evaluator and verifier digest pinning;
- explicit A → B capsule lineage and episode/journal linkage checks;
- inspect/replay CLI with root-bound inspect receipts and distinct integrity, trust, incomplete, and replay-failure exit statuses;
- adversarial unit fixtures for traversal, duplicate paths, symlink entries, payload tampering, trust mismatches, replay prerequisites and inspect-receipt binding.

Still required before v1 is complete:

- a clean-machine end-to-end `VERIFIED` run against a signed Qwen proof bundle;
- configuration of the user's own Ed25519 signing key as a GitHub Actions secret and pinning its public key in the local trust configuration.
