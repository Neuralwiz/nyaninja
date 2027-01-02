# NyaNinja engineering rules

1. Inspect the repository and source systems before adding a capability. Decide: reuse, connect, repair, replace or create.
2. One Operator and one project truth. Capabilities do not create competing task engines, journals, project registries or memory stores.
3. Policy is executable. Never rely on prompts to enforce write scope, protected files, approval, budget, idempotency or network restrictions.
4. Freeze evaluation rules during evolution. A candidate may not modify tests, contracts, schemas, security policy or CI gates used to judge it.
5. Evidence before status. Model prose is not a receipt. Missing, stale, contradictory or unbound evidence is not_run or needs_human, never passed.
6. Separate source checks, unit tests, build, runtime, browser, visual review and deployment states.
7. Use proportionate verification; expand checks when contracts, execution, security, persistence or deployment are affected.
8. Isolate untrusted execution. Model-generated code must not execute on the host with ambient secrets or unrestricted network/filesystem access.
9. Production deployment, destructive actions, publishing, sending, purchases and irreversible operations require explicit authorization.
10. Preserve user data, journals, checkpoints and migration state unless an explicit reviewed migration says otherwise.
11. No placeholder capabilities, decorative status, duplicate engines or speculative abstractions without a working vertical slice.
12. Report exact commit SHA, checks run, checks not run, and whether CI/runtime/browser/deployment evidence exists.
13. Active development has one shared Autonomous Engineering Core: Operator, Mission, policy, journal, evidence, verification, recovery and production Worker health. Creative construction, web production, repository stewardship and application intelligence are applications of that same core, not separate engines. Pause robotics and new specialist expansion unless a change is required to keep the shared runtime, CI or production Worker healthy. Preserve existing code and project data. Follow [Engineering core focus](docs/strategy/engineering-core-focus-2026-12-21.md).

## Integration-first decision rule

Our goal is to reach the point where the question is no longer how to make NyaNinja more intelligent, but what to use its intelligence for.

- Identify and remove the most limiting factors for system coherence and functional interoperability.
- Prefer verified end-to-end integration, semantic integrity and consolidation over architectural expansion. Reuse or remove redundant paths only after inspecting callers and preserving unique contracts.
- Close existing verification and delivery blockers before starting unrelated work. A new intelligence component requires a demonstrated gap that existing components cannot close.
- Measure success by unfamiliar tasks completed, independently verified outcomes, recovery, cost and transfer of verified methods—not module count.
- Use the active [engineering core focus](docs/strategy/engineering-core-focus-2026-12-21.md) as the sole strategic queue. Dated audits, experiments and future designs are reference material, not instructions to implement.

## Product and source ownership

- The canonical ownership/reuse rules are in [Ecosystem source-of-truth and selective adaptation](docs/architecture/ecosystem-source-of-truth.md). Read it before cross-repository work or any new agent/browser/runtime capability.
- NyaNinja WebAgent work always targets this repository. `Neuralwiz/agent` is a frozen legacy experiment, not a runtime dependency or alternate implementation target. Ninja remains a separate product. Serpent and Serpent Omega are reference sources only.
- Adapt useful invariants into existing NyaNinja Operator, Mission, capability registry, policy, journal, evidence and verifier paths. Never copy a parallel agent loop, Mission state machine, journal, memory store, project registry or scheduler.
- Every cross-project reuse must document the exact source commit/files, NyaNinja destination path, reuse decision, contract/security mapping, tests and removal of any superseded path. If an existing NyaNinja path already provides the outcome, repair or extend it instead.
- Do not delete the legacy Agent repository, Worker, custom domain or Durable Object data until the separate retirement gates in the canonical document are satisfied.

## Source-first investigation (mandatory)

Before modifying implementation, inspect the current revision, actual entry point, relevant callers and callees, state ownership, policy and existing tests. Follow the affected execution path; use runtime observations or a reproducible failure when available. Documentation, prior conversations and model summaries are not substitutes for source inspection. Do not infer missing functionality from an old plan or add a replacement before locating the existing implementation. Report unverified links in the chain explicitly. Update documentation only after establishing what changed and what was verified.

Work in a closed evidence loop: reproduce or inspect the failing behavior, locate the responsible code, make the smallest sufficient change, run the relevant regression checks, then inspect the exact resulting commit and required CI. Do not start unrelated improvements while the current fix is unverified. If execution is unavailable, state the blocker and distinguish a proposed or pushed patch from a verified fix. Use targeted source searches and read callers before broad scans; do not reread unchanged files without a new question. Preserve owner intent and unrelated behavior. Historical documents are optional context, not a work queue.

## Documentation discipline

- Treat source code, tests, Wrangler configuration and the active CI workflow as implementation evidence. A README, roadmap, design document or old commit is not proof that a feature is connected or live.
- Keep `README.md` concise and user-facing. Put operational rules here, security boundaries in `SECURITY.md`, and detailed architecture/contracts in the relevant `docs/` document.
- Before changing a documented capability, verify its current entry point, adapter/bindings, tests and deployment prerequisites. Label designed, implemented, connected, tested, live and independently verified as distinct states. A pending PR is not main; a source reference is not runtime evidence. Date historical inventories and record the inspected SHA. Prefer a short current contract plus links to historical evidence over repeated roadmaps. Never remove unique security, migration or acceptance constraints merely to shorten a document.
- When behavior changes, update the smallest authoritative document(s) in the same change. Remove stale claims rather than appending another competing explanation.
- Documentation-only changes must not claim a production deployment or a new runtime version.

## Production operations

- The canonical Worker identity, bindings, persistent resources, and live verification checklist are owned by [Production Worker operations](docs/operations/production-worker.md). Do not duplicate its resource inventory here.
- Use [Fast, safe development and verification](docs/architecture/development-fast-lane.md) for CI, test tiers, the one-PR-to-main contract and release reporting. See also [Branch governance](docs/architecture/branch-governance.md).
- Do not rename or recreate the production Worker, Durable Object namespaces, R2 bucket or rate-limit resources as a cleanup shortcut.
- Deploy only through the repository's guarded production path after the exact-head checks pass. Never deploy from a stale checkout or run competing manual deployments.
- After deployment, verify the live health tag and a representative application smoke test. A successful build is not proof of a successful deployment or correct product behavior.

## Development speed and verification tiers

The one-PR-to-main convention below applies to authorized repository maintainers and their explicitly authorized development tooling. It does not expand NyaNinja's runtime GitHub grants: the Worker writeback path requires owner approval and creates a mission branch/PR, not a default-branch update. Never bypass that boundary through the terminal.

- `main` is the stable production branch. Deliver each change on a short-lived work branch with one pull request against `main`. `development` is retained and is no longer a mandatory intermediate.
- **One active maintainer integration PR repository-wide.** Check all open PRs (including drafts) before starting work. Continue the designated active integration branch for related changes; queue unrelated work instead of opening another PR. See [Branch governance](docs/architecture/branch-governance.md) for the mandatory consolidation and retirement procedure.
- Merge to `main` only after the required exact-SHA checks for the changed files pass. Only `main` is deployed to production.
- Never force-push `main` or `development`, rewrite published history, or push while a production migration is only partially applied.
- Do not weaken the exact-SHA deploy gate: the primary `verify` check and applicable latest main workflows must satisfy `scripts/await-github-ci.mjs`. Classify required checks with `scripts/verification-scope.mjs`. Do not run comprehensive Browser Proof for unrelated Worker API changes; the full unit suite and focused Worker API contract tests remain required, and browser-facing contract changes must explicitly run the relevant browser proof.
- Documentation-only changes should not consume CI or production build capacity. Keep workflow path filters and this policy synchronized.
- Keep artifact URL validation, browser inspection, and build-event presentation logic in `src/runner/artifact-browser-contract.mjs`; preserve the `worker-api.mjs` named exports until callers have been migrated deliberately. Changes to this module must run Browser Game Proof.
- Measure progress by verified improvements, time from problem to verified change, and cost per verified improvement. Pull-request count is not a product metric.
- `scripts/run-fast-check.mjs` is the patch-level check. `scripts/deliver-change.mjs` classifies the branch diff, runs fast then integration checks and can wait for GitHub. It never merges or deploys. The owner still authorizes merge and production deployment. Slow CI or deploy stays a pending delivery.
