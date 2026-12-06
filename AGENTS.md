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

## Deploying (Cloudflare)

- `wrangler.jsonc` top level is **production**: Worker `nyaninja-repair-control`, custom domain `nyaninja.cryptchat.chat` (declared in config), `workers_dev` off. Never rename it or rewrite its Durable Object migrations; project state lives there.
- `env.staging` is **staging**: Worker `nyaninja-staging` at `https://nyaninja-staging.planka.workers.dev`, own Durable Objects and R2 bucket `nyaninja-game-assets-staging`, no containers. Test there, not against production.
- **Topology.** A push to `main` makes Cloudflare Workers Builds deploy **staging** only. Production (`nyaninja-repair-control`) is built by Workers Builds **only from the `production` branch** (trigger `branch_includes: ["production"]`); a push to `main` never changes production. Docs-only changes (`docs/**`, `*.md`) are skipped by both triggers.
- **Promote = `node scripts/deploy.mjs`** (the only way agents release; `--dry-run` checks everything, `--staging` stops after staging). It refuses a dirty tree, anything but the latest `origin/main`, an `origin/production` that is not an ancestor (fast-forward only, never force), failing tests, and a staging/production that already runs a commit HEAD does not contain. It then verifies staging (`/health` tag == HEAD and the static page loads), fast-forwards `production` to HEAD, waits for Workers Builds to deploy it and verifies `https://nyaninja.cryptchat.chat/health`. If only docs changed, production keeps its tag by design and the script says so.
- Alternative entry points to the same flow: run the *Promote to production* workflow manually (with a green-CI SHA), or put `[promote]` in a main commit message. Never `git push origin production` by hand, never `wrangler deploy` for production, never edit the Workers Builds trigger without telling the owner; concurrent manual deploys from stale checkouts have overwritten newer production versions.
- Every version is tagged with its commit; `GET /health` returns `version.tag`. Roll back with `npx wrangler rollback <version-id>` (list: `npx wrangler deployments list`) and report it; afterwards move `production` back only via a new fast-forward fix commit.
- `POST /api/chat` is limited to 10 requests/min per IP and other `POST /v1/*` to 120/min per IP (Workers rate-limiting bindings).
