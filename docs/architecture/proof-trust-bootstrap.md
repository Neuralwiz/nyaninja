# Portable proof trust bootstrap

The clean-machine verifier is deliberately fail-closed. A valid archive is not
`VERIFIED` until the verifier can independently establish the producer key,
evaluator, verifier and (when attached) sandbox adapter trust roots.

## GitHub repository configuration

In **Settings → Secrets and variables → Actions**, configure:

| Name | Storage | Purpose |
| --- | --- | --- |
| `NYANINJA_PROOF_SIGNING_PRIVATE_KEY` | Secret | Ed25519 private key used only by the proof producer |
| `NYANINJA_PROOF_SIGNING_KEY_ID` | Variable | Stable, non-secret key identifier |
| `NYANINJA_PROOF_TRUSTED_PUBLIC_KEY` | Variable | Independently pinned public key PEM |
| `NYANINJA_PROOF_TRUSTED_EVALUATOR_SHA256` | Variable | Trusted route-segment evaluator digest |
| `NYANINJA_PROOF_TRUSTED_VERIFIER_SHA256` | Variable | Trusted independent verifier digest |
| `NYANINJA_PROOF_TRUSTED_ADAPTER_SOURCE_SHA256` | Variable | Trusted self-repair proof producer/adapter source digest |
| `NYANINJA_PROOF_TRUSTED_RUNNER_SHA256` | Variable | Trusted Bubblewrap executor source digest |
| `NYANINJA_PROOF_TRUSTED_CONFORMANCE_EVALUATOR_SHA256` | Variable | Trusted adapter-conformance evaluator digest |
| `NYANINJA_PROOF_TRUSTED_PROBE_SUITE_SHA256` | Variable | Trusted isolation probe-suite digest |
| `NYANINJA_PROOF_TRUSTED_ENVIRONMENT_SHA256` | Variable | Trusted Bubblewrap execution-environment digest |

Generate a dedicated Ed25519 key pair in a trusted environment. Keep the
private key out of the repository and out of chat:

```sh
openssl genpkey -algorithm ED25519 -out proof-signing-private.pem
openssl pkey -in proof-signing-private.pem -pubout -out proof-signing-public.pem
```

Store the complete private PEM as the GitHub Actions secret and the complete
public PEM as the `NYANINJA_PROOF_TRUSTED_PUBLIC_KEY` variable. Choose a stable
key ID and use the same value for `NYANINJA_PROOF_SIGNING_KEY_ID`.

## Pinning rules

The six SHA-256 trust values for the evaluator, verifier, adapter source,
runner, conformance evaluator, probe suite and environment are trust roots,
not values to copy blindly from an arbitrary proof archive. Derive and review
them from the exact trusted source revision and runner contract. The source
inputs are:

- Evaluator: `src/repair/route-segment-evaluator.mjs`
- Independent verifier: `scripts/verify-self-repair-proof.mjs`
- Adapter/producer source: `scripts/run-self-repair-proof.mjs`
- Runner: `src/repair/bubblewrap-executor.mjs`
- Conformance evaluator: `src/core/adapter-conformance.mjs`
- Probe-suite digest: canonical probe definition plus the adapter-source digest
- Environment digest: canonical `executor.environment` emitted by the trusted
  Bubblewrap executor

The example trust config at
`docs/architecture/proof-trust-config.example.json` shows the exact
`adapterConformance` object shape. Its placeholders are intentionally invalid;
replace them only with independently reviewed 64-character lowercase SHA-256
values. Do not derive trust pins from an untrusted downloaded bundle or from
the same unreviewed workflow output they are intended to verify.

## Expected workflow behavior

The portable verification job checks all required values before invoking
`nyaninja verify`. If any are absent, it writes an `INCOMPLETE` receipt with
the missing variable names and exits non-zero. That is intentional: it must
not silently downgrade missing trust roots to a green result.

Workers Builds treats that non-zero workflow conclusion as a failed product
deploy. A commit that changes a self-repair path therefore stays off
production until the nine `NYANINJA_PROOF_*` values above are configured and
the clean-machine job passes. Do not fill those values from the candidate
commit, from this repository's own workflow output, or from an agent that
also writes the code being trusted. An independent operator generates the
Ed25519 key, stores the private PEM as a secret, and pins each digest from a
reviewed source revision. The autonomous repair chain stays inactive until
that independent pin exists. Missing roots remain `INCOMPLETE`, not verified.

A configured run can still fail if a pin no longer matches the checked-out
source. Such a failure requires review and an intentional trust-root update;
do not automatically refresh pins from the candidate commit.

The producer may create an unsigned archive when the signing secret is absent
so local inspection and other proof stages remain useful. An unsigned archive
cannot establish signature trust and must never be reported as
`VERIFIED`.

## Owner restoration procedure

Only a repository owner can restore these roots. A candidate commit, workflow
or agent must not write the pins or approve its own trust roots.

1. On a trusted machine, check out the reviewed source revision that should
   become the trust baseline. Do not use an unreviewed candidate bundle.
2. Recompute the six SHA-256 pins from that checkout (helper:
   `node scripts/measure-proof-trust-roots.mjs` prints **unapproved** measurements and
   GitHub variable names for owner review only):
   `src/repair/route-segment-evaluator.mjs`,
   `scripts/verify-self-repair-proof.mjs`,
   `scripts/run-self-repair-proof.mjs`,
   `src/repair/bubblewrap-executor.mjs`,
   `src/core/adapter-conformance.mjs`,
   the canonical probe-suite object plus adapter-source digest, and
   canonical `executor.environment`.
3. Generate a dedicated Ed25519 key pair out of band. Keep the private PEM
   off the repository, chat and CI logs.
4. In **Settings → Secrets and variables → Actions**, store
   `NYANINJA_PROOF_SIGNING_PRIVATE_KEY` as a secret and the public PEM, key ID
   and six reviewed digests as variables.
5. Re-run **Self-repair proof** with `workflow_dispatch` on the reviewed
   revision. The clean-machine job must report `VERIFIED`. An `INCOMPLETE`
   result with missing names means the roots are still unset.
6. After any later change to a pinned file, review and update that pin
   intentionally. Do not refresh pins from the candidate they are meant to
   judge.

