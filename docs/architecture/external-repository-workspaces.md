# External repository workspaces

## Purpose

Let NyaNinja inspect and repair an unfamiliar Git repository without changing its live deployment or treating the repository as a Studio-created project. This is an extension of the existing Operator, not a second agent platform.

The repository workspace belongs to one Mission and has a pinned source identity. The existing Linux execution container is the interactive project computer; the existing offline RepairSandbox evaluates candidates; the existing Browser Run observes the exact artifact; the existing Mission journal records the evidence.

## Current implementation status

The first provider-control slice is implemented on the existing project Durable Object:

- GitHub App user authorization uses a project-bound, single-use OAuth state with a ten-minute expiry.
- Access and refresh tokens are encrypted by the existing project connection vault; only connection metadata is returned to the browser.
- The provider lists repositories visible through the user's installations of the GitHub App. A repository must appear in that grant list before it can be snapshotted.
- A repository snapshot resolves the requested ref to an immutable commit SHA, records the upstream tree SHA, validates tree entries, excludes secret-like paths, and stores a bounded manifest record in the same project Durable Object.
- A separate owner-authorized materialization action revalidates the repository grant and exact commit/tree, fetches the pinned Git blobs, verifies Git object hashes plus per-file SHA-256, and persists the resulting text files as an immutable snapshot generation in the same Durable Object.
- The snapshot generation is read back only through a server-side coordinator method that re-verifies every blob and the aggregate content digest. Import does not run package scripts, build commands, migrations or application code.

Required Worker secrets are `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, and the existing `CONNECTION_VAULT_ENCRYPTION_KEY`. The GitHub App should request only read access to repository metadata and contents, and should be installed only on repositories the user intends NyaNinja to access. Its user authorization callback must be configured as:

`https://nyaninja.cryptchat.chat/api/connections/github/callback`

The first implemented endpoints are project-owner authenticated:

- `POST /v1/projects/:projectId/connections/github/authorize`
- `GET /v1/projects/:projectId/connections/github`
- `GET /v1/projects/:projectId/connections/github/repositories`
- `POST /v1/projects/:projectId/connections/github/snapshot`
- `GET /v1/projects/:projectId/connections/github/snapshots`
- `GET /v1/projects/:projectId/connections/github/snapshots/:snapshotId`
- `POST /v1/projects/:projectId/connections/github/snapshots/:snapshotId/materialize`
- `DELETE /v1/projects/:projectId/connections/github/:accountId`

The manifest response includes a runner-import preflight. It compares every manifest path and size with the current project-workspace policy. The ordinary Linux workspace importer now fails closed if even one path would be filtered out; partial imports can no longer look successful.

Keep two boundaries distinct:

- **Source materialization** stores a complete, bounded, immutable text snapshot. It allows repository metadata such as `.github`, `.gitignore` and `wrangler.jsonc` to remain available as read-only source.
- **Ordinary project-workspace import** still rejects protected/hidden paths. A preflight result of `blocked` means the snapshot cannot be copied into that writable workspace as-is; it does not prevent the dedicated immutable source snapshot from being stored.

The materializer currently supports at most 300 files, 4 MiB total and 256 KiB per file, with four concurrent blob fetches. It rejects case-folding path collisions, invalid UTF-8/binary files, unsupported modes, missing blobs and any Git object or SHA-256 mismatch. The current first profile is text-only; binary assets need a separate bounded binary-store path before they can be included in an executable repository generation.

### Real benchmark target: Neuralwiz/agent

The first external benchmark is the owner's separate `Neuralwiz/agent` repository, pinned read-only at commit `9939f5eb30fb2f0834cd491761393246f257abbb` (tree `499132f4015adbb7b360267b04365278696f447d`). Its observed Git tree contains 49 files and 198,672 bytes, comfortably below the current 300-file / 4-MiB text-workspace limits.

The repository exposes a real integration mismatch: its source tree includes `.github/workflows/deploy.yml`, `.dev.vars.example`, `.gitignore` and `wrangler.jsonc`. The current project-workspace policy intentionally rejects hidden paths, GitHub workflow paths and Wrangler configuration. Those protections must not be weakened to make this benchmark pass. The dedicated immutable snapshot store preserves these files read-only; the ordinary workspace preflight continues to report them as blockers.

The benchmark's pinned main commit has a successful `Verify Agent build` workflow, which runs `npm test`, `npm run build`, a live Worker health check and a Cloudflare Access protection check. That is baseline evidence from the target repository's own CI, not a NyaNinja reproduction. The repository has no committed dependency lockfile, so a Project Rescue Mission must create and pin a generated dependency-resolution receipt before it can claim repeatable baseline/candidate execution.

A controlled red fixture also exists on branch `benchmark/nyaninja-project-rescue-swedish-actions`, commit `db00af178d347e07826f633e430f19173b8265fd`. Its only change from the pinned main commit is a test-only addition to `tests/security.test.ts`; it adds Swedish identity/payment/submission labels that the current English-centric classifier treats as ordinary reads. This is a benchmark branch, not a change to Agent main. The expected failures were confirmed against the current classifier patterns; no CI run has been claimed for that branch.

The next integration step is to bind the materialized snapshot generation to a Mission and feed its immutable source files into the existing RepairAgent and isolated execution path. The current materializer does not yet create a Mission-bound working copy, reproduce the red test, generate a candidate or run Browser Run against an external repository.

## Source identity

Every checkout must bind:

- provider and canonical repository identity;
- authorized installation/account and explicit repository grant;
- requested ref as user intent, plus the resolved immutable commit SHA;
- upstream tree SHA and a normalized import-manifest digest;
- Mission ID, run ID and workspace generation;
- candidate source digest, build artifact digest and verification receipts.

A branch name is not a stable source identity. After checkout, all repair and verification operations use the pinned commit and candidate generation. If the upstream branch moves, NyaNinja must not silently rebase or change the source under an active Mission.

## Secure provider boundary

GitHub access must use an installed GitHub App and least-privilege repository permissions. The Worker-side provider adapter obtains a short-lived GitHub App user access token through the OAuth authorization flow and refreshes it server-side. The token can access only resources granted to the App installation and the authorizing user. Tokens never enter the model prompt, Linux environment, Browser Run, candidate sandbox, build artifact or journal.

The provider adapter fetches the pinned repository tree/archive and returns source bytes plus provenance. Before materialization, NyaNinja validates archive paths, file types, symlinks, submodules, case-collisions, file count, per-file size, total size and excluded secret/build paths. It rejects traversal and special files. It does not execute repository scripts during import.

A GitHub archive-based checkout may not include local Git history. Upstream commit/tree identity is retained as explicit provenance; the candidate workspace uses its own immutable generation. If full Git history is needed later, add a provider-mediated fetch protocol without exposing credentials to the container.

## Workspace lifecycle

1. **Authorize:** verify account principal, installation, repository grant and requested capability.
2. **Resolve:** fetch repository metadata and resolve the requested ref to one immutable commit.
3. **Import:** fetch and validate a bounded source snapshot; store immutable manifest/provenance in the existing project/Mission storage architecture.
4. **Materialize:** create a clean checkout in the existing Linux execution container, isolated by repository/Mission namespace. Never overwrite another active workspace.
5. **Discover:** inspect actual manifests, lockfiles, scripts, CI, language/runtime, assets and entrypoints. Treat discovered commands as proposals, not automatic permission.
6. **Prepare:** run approved dependency preparation in the network-enabled execution zone with time, disk, process and output limits. Capture lockfile and environment provenance.
7. **Reproduce:** run the project's own relevant build/test commands and launch its actual app/game in Browser Run. Record the baseline failure before editing.
8. **Repair:** invoke the existing RepairAgent with an immutable baseline, explicit write set and same Mission identity. Model output is bounded candidate edits, never shell authority.
9. **Evaluate:** run frozen trusted tests in the offline RepairSandbox. Then rebuild and observe the exact candidate artifact in Browser Run. The evaluator must not share candidate write access.
10. **Review:** present the exact diff, upstream commit, candidate digest, test results, runtime evidence and unresolved gaps. Candidate remains pending owner approval.
11. **Export:** after approval, create a branch/commit through the GitHub provider adapter using the reviewed candidate tree. Verify the resulting remote commit and tree digest.
12. **Deploy:** deployment is a separate explicit action through the connected deployment provider. Production is never a default target.

## Storage and scale

Do not force a full external repository into the Studio workspace's current 300-file/4-MiB source limits. Use bounded, content-addressed repository manifests/blobs and a repository workspace generation associated with the existing Mission. Reuse existing storage primitives and journal; do not introduce a parallel agent database, memory, event stream or repair engine.

The execution container is a materialized working copy, not the authority. The immutable source manifest, Mission journal and provider identity are authoritative. Container loss must permit deterministic rematerialization from the pinned source snapshot.

## Safety and execution policy

- Import is read-only and does not run install hooks, build scripts, migrations or application code.
- Dependency preparation is a separate, bounded phase. Candidate evaluation runs offline.
- Do not expose production secrets, database credentials, payment keys or live customer data to repository code.
- Unknown code is untrusted. Do not run deployment scripts or migrations automatically.
- Treat generated output, `.git`, dependency directories, caches, secrets and binary assets according to explicit import policy; never silently omit required project assets while claiming a complete checkout.
- A partial or truncated import is marked incomplete and cannot be used for a passing verification claim.
- External PR/commit export and production deployment require distinct approvals.

## Initial supported profile

The first end-to-end profile should target one bounded web/game repository with a reproducible Node lockfile and test/build scripts. It should prove:

- source import matches the pinned upstream tree/manifest;
- baseline failure is reproduced before edits;
- model-generated candidate is isolated and source-bound;
- frozen project tests run against the exact candidate;
- exact candidate artifact is observed in Chromium;
- the original failure is fixed and no selected regression appears;
- a fresh verifier can reproduce the result;
- export creates the expected remote commit only after approval.

Other language ecosystems remain unsupported until their preparation and evaluator profiles are implemented and tested. No universal repair claim should be made from one successful Node project.
