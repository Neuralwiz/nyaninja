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

## Product and source ownership

- The canonical ownership/reuse rules are in [Ecosystem source-of-truth and selective adaptation](docs/architecture/ecosystem-source-of-truth.md). Read it before cross-repository work or any new agent/browser/runtime capability.
- NyaNinja WebAgent work always targets this repository. `Neuralwiz/agent` is a frozen legacy experiment, not a runtime dependency or alternate implementation target. Ninja remains a separate product. Serpent and Serpent Omega are reference sources only.
- Adapt useful invariants into existing NyaNinja Operator, Mission, capability registry, policy, journal, evidence and verifier paths. Never copy a parallel agent loop, Mission state machine, journal, memory store, project registry or scheduler.
- Every cross-project reuse must document the exact source commit/files, NyaNinja destination path, reuse decision, contract/security mapping, tests and removal of any superseded path. If an existing NyaNinja path already provides the outcome, repair or extend it instead.
- Do not delete the legacy Agent repository, Worker, custom domain or Durable Object data until the separate retirement gates in the canonical document are satisfied.

## Documentation discipline

- Treat source code, tests, Wrangler configuration and the active CI workflow as implementation evidence. A README, roadmap, design document or old commit is not proof that a feature is connected or live.
- Keep `README.md` concise and user-facing. Put operational rules here, security boundaries in `SECURITY.md`, and detailed architecture/contracts in the relevant `docs/` document.
- Before changing a documented capability, verify its current entry point, adapter/bindings, tests and deployment prerequisites. Label designed, implemented, connected, tested, live and independently verified as distinct states.
- When behavior changes, update the smallest authoritative document(s) in the same change. Remove stale claims rather than appending another competing explanation.
- Documentation-only changes must not claim a production deployment or a new runtime version.

## Deploying (Cloudflare)

- `wrangler.jsonc` top level is **production**: Worker `nyaninja-repair-control`, custom domain `nyaninja.cryptchat.chat` (declared in config), `workers_dev` off. Never change its name with a name-only config edit. A reviewed rename must transfer all four Durable Object namespaces and cut over the custom domain without losing project state.
- **One Worker, no staging.** `nyaninja-repair-control` is the only NyaNinja Worker on Cloudflare (there is no `env.staging`, no `nyaninja-staging`, no `production` branch). Test locally and in CI; verify live with `/health`.
- **Deploy = push to `main`.** GitHub Actions `verify` is the authoritative test gate: it runs the full unit suite, required Bubblewrap integration, repair acceptance and source syntax checks. Cloudflare Workers Builds waits for the `verify` check and every other GitHub Actions check triggered for the exact `WORKERS_CI_COMMIT_SHA` via `node scripts/await-github-ci.mjs` (including Browser Proof when its path filters match); only successful checks proceed to the Cloudflare syntax check and `wrangler deploy --tag <commit>`. A missing, cancelled, failed or timed-out check fails closed; conditionally skipped optional jobs are ignored. Do not run the full `npm test` suite a second time in Cloudflare Builds. GitHub CI skips documentation-only pushes (`docs/**` and Markdown files); test-only changes still run CI. Cloudflare Workers Builds skips docs/test-only changes, so `/health` keeps its tag for those commits by design.
- **`node scripts/deploy.mjs`** is the verifier (and the emergency direct path). It refuses a dirty tree, anything but the latest `origin/main`, failing tests (Bubblewrap sandbox tests tolerated outside CI), and a production that already runs a commit HEAD does not contain (no going backwards, no deploy fights). It then waits for Workers Builds and checks that `https://nyaninja.cryptchat.chat/health` reports the HEAD commit and the page loads. `--direct` deploys with wrangler itself instead of waiting for Builds (same guards). Never run `wrangler deploy` by hand otherwise; concurrent manual deploys from stale checkouts have overwritten newer production versions.
- Every version is tagged with its commit; `GET /health` returns `version.tag`. Roll back with `npx wrangler rollback <version-id>` (list: `npx wrangler deployments list`) and report it; afterwards move `production` back only via a new fast-forward fix commit.
- `POST /api/chat` is limited to 10 requests/min per IP and other `POST /v1/*` to 120/min per IP (Workers rate-limiting bindings).

## Development speed and verification tiers

- Follow [Fast, safe development and verification](docs/architecture/development-fast-lane.md) for the direct-to-main workflow, path-scoped Browser Proof, queue behavior and proportional verification.
- Routine implementation commits go directly to `main` in small, independently revertible units; use PRs for external review, held changes or risky migrations, not as a mandatory merge ceremony.
- Do not weaken the exact-SHA `verify` deploy gate. Do not run comprehensive Browser Proof for unrelated Worker API changes; the full unit suite and focused Worker API contract tests remain required, and browser-facing contract changes must explicitly run the relevant browser proof.
- Documentation-only changes should not consume CI or production build capacity. Keep workflow path filters and this policy synchronized.
- Keep artifact URL validation, browser inspection, and build-event presentation logic in `src/runner/artifact-browser-contract.mjs`; preserve the `worker-api.mjs` named exports until callers have been migrated deliberately. Changes to this module must run Browser Game Proof.
