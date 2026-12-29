# External repository workspaces

## Purpose

Let NyaNinja inspect and repair an unfamiliar Git repository without changing its live deployment or treating the repository as a Studio-created project. This is an extension of the existing Operator, not a second agent platform.

The repository workspace belongs to one Mission and has a pinned source identity. The existing Linux execution container is the interactive project computer; the existing offline RepairSandbox evaluates candidates; the existing Browser Run observes the exact artifact; the existing Mission journal records the evidence.

## Current implementation status

The provider and materialization path is implemented on the existing project Durable Object and Worker:

- GitHub App user authorization uses a project-bound, single-use OAuth state with a ten-minute expiry.
- Access and refresh tokens are encrypted by the existing project connection vault; only connection metadata is returned to the browser.
- The provider lists repositories visible through the user's installations of the GitHub App. A repository must appear in that grant list before it can be snapshotted.
- Owned Studio projects can call `github_diagnose_source` and `github_inspect_public_source` without a GitHub connection. Diagnosis reports public visibility, connection state and the missing write/PR path separately. Public inspection confirms `private === false`, never sends a token, fails closed for private or missing repositories, and does not materialize files or weaken workspace import policy. A missing connection blocks private GitHub operations only.
- `product_source_checkout` clones a confirmed-public repository into a Mission-bound checkout on the existing execution computer, with recent Git history. Preflight returns `READY`, `RESUMABLE`, `ISOLATED_NEW_CHECKOUT` or `BLOCKED` with the Mission, project, requested commit, actual commit, dirty count, lease and any saved patch path. A dirty leftover tree is preserved by parking it under `/opt/nyaninja-missions`; the new Mission receives a clean checkout. Resume continues the same Mission root and base commit. Concurrent Missions do not share a writable tree. The canonical path remains `/opt/nyaninja-source` when this Mission owns it; otherwise the receipt `terminalCwd` is the isolated root. It does not import the repository into the Studio project workspace. After a verified Mission-bound checkout, `terminal_exec` may use that receipt cwd. Terminal access is denied when the Mission has no bound checkout, even if a leftover tree still exists. A successful `cat`, `head` or `tail` of a checkout file, including one that starts a successful `&&` chain, and a verified `mission_laboratory_inspect` are source reads. `github_diagnose_source` and `product_source_checkout` are not. If diagnosis ran and no later GitHub inspect or checkout content read occurred, Studio keeps the run `completed_with_caveat`. Arbitrary paths outside `/workspace` and that verified checkout root remain denied. `product_source_save_patch` writes the current diff to `self-repair/` in that project workspace so edits survive the run. The saved patch is a source mutation: constructor tests in the checkout are command evidence only, replay of those checks is bound to the checkout commit and identity digest, recovery commands still run when that identity is unavailable, and independent Laboratory verification stays `not_run` until the verifier binds that exact patch.
- `github_writeback_prepare` binds that saved patch to a granted repository and exact base commit. `github_writeback_publish` applies the patch on a new `nyaninja/` branch and opens or reuses a pull request only after an owner permit bound to the repository, base SHA, patch digest, branch and text. For `Neuralwiz/nyaninja`, publish and `mission_laboratory_writeback_prepare` require a passed independent Laboratory verification of the exact patch and base commit in the same Mission, read from the Mission task store or hash-verified run journals. Write permission is read from the GitHub App installation and also requires the connected user's push right. It fails closed when contents or pull request write is missing, the default branch moved, the mission branch diverged, or the patch touches a protected path. It never updates the default branch. `github_writeback_verify` reads the branch head and check runs; missing checks stay `not_run`. Live publishing still requires the GitHub App grant to include contents write. The current documented App permission remains contents read until the owner changes it.
- A repository snapshot resolves the requested ref to an immutable commit SHA, records the upstream tree SHA, validates tree entries, excludes secret-like paths, and stores a bounded, content-addressed manifest record in the same project Durable Object.
- Snapshot creation remains read-only and reports `materialization: not_run`; it does not silently change the active workspace.
- The Connections page can import a pinned snapshot into an empty project workspace. The Operator can pin a snapshot with `github_snapshot_repository` and request `github_materialize_workspace`; the import then waits for an owner permit bound to the exact repository, commit and manifest.
- An explicit owner-authenticated materialization request fetches every blob from the pinned manifest, verifies Git blob SHA-1, canonical base64, UTF-8 text and SHA-256 content, then imports the complete file set into the existing project workspace in one Durable Object transaction. HTTP and Operator use the same stored-snapshot materialization helper.
- The import is bound to project, snapshot, repository, commit, tree and manifest identity. It requires the expected empty workspace revision, is idempotent by a deterministic import ID, and cannot overwrite a non-empty workspace.
- A durable import receipt records the exact file inventory and workspace revision. The Worker reads the receipt and workspace back, verifies every file and only then reports `materialization: verified`. An interrupted response is reconciled from the same receipt instead of blindly repeating the import.
- The workspace remains execution-blocked while import verification is pending. Unsupported, sensitive, oversized, binary or otherwise incompatible source files fail closed; the policy limits are not weakened to make a repository fit.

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

The snapshot endpoint now also returns a read-only materialization preflight. It compares every manifest path and size with the current runner import policy and reports blockers before any file is copied. The Linux importer fails closed if a snapshot contains even one path it would otherwise filter out; a partial import can no longer look successful.

The preflight is not a checkout. A result of `ready` means only that the manifest fits the current import limits and path policy. The separate materialization endpoint performs the actual pinned-blob import and receipt/readback verification; a `blocked` result must never be sent to the importer.

### Real benchmark target: Neuralwiz/agent

The first external benchmark is the owner's separate `Neuralwiz/agent` repository, pinned read-only at commit `9939f5eb30fb2f0834cd491761393246f257abbb` (tree `499132f4015adbb7b360267b04365278696f447d`). Its observed Git tree contains 49 files and 198,672 bytes, comfortably below the current 300-file / 4-MiB text-workspace limits.

The repository exposes a real integration mismatch: its source tree includes `.github/workflows/deploy.yml`, `.dev.vars.example`, `.gitignore` and `wrangler.jsonc`. The current project-workspace policy intentionally rejects hidden paths, GitHub workflow paths and Wrangler configuration. Those protections must not be weakened to make this benchmark pass. The snapshot preflight reports these paths as blockers, while ordinary source such as `src/core/security.ts` remains compatible.

The benchmark's pinned main commit has a successful `Verify Agent build` workflow, which runs `npm test`, `npm run build`, a live Worker health check and a Cloudflare Access protection check. That is baseline evidence from the target repository's own CI, not a NyaNinja reproduction. NyaNinja must still fetch and verify the exact source blobs, create a Mission-bound immutable generation, and reproduce the baseline in its own isolated execution environment before claiming Project Rescue success.

The remaining acceptance gap is not basic materialization: it is proving a complete owner-requested Mission from pinned source through isolated execution, repair, independent verification and exact artifact delivery. The materialization endpoint itself does not run repository code, dependency installation, build scripts or deployment commands.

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
