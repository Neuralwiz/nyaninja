# NyaNinja production Worker

This file is the operational source of truth for the production Worker identity. It exists to prevent a second, disconnected "agent" or "nyaninja" Worker from being created by mistake.

## Canonical production identity

- GitHub repository: `Neuralwiz/nyaninja`
- Production branch: `main`
- Wrangler config: `wrangler.jsonc`
- Wrangler script name: `nyaninja-repair-control`
- Entrypoint: `src/runner/worker.mjs`
- Production custom domain: `nyaninja.cryptchat.chat`
- Declared artifact custom domain: `artifacts.cryptchat.chat` (same Worker; not live until an approved deploy attaches it)
- Cloudflare environment: `production`

The Cloudflare script name is a legacy operational identifier, not a separate agent or product. This Worker is NyaNinja. The production domain is attached directly to this script.

Generated games and workspace previews are declared to run on `artifacts.cryptchat.chat`, a second custom domain of this same Worker. Studio stays on `nyaninja.cryptchat.chat`. Rechecked 2026-12-31: Cloudflare still lists only `nyaninja.cryptchat.chat` for this script; `artifacts.cryptchat.chat` is not attached, the zone has no DNS record for that name, and public DNS returns no address. A custom-domain deploy of `wrangler.jsonc` is what creates the DNS record and hostname certificate. Do not add a dashboard-only DNS record as a substitute. Until that deploy, production game isolation is not live.

## Related Worker — keep separate

The Cloudflare account currently also contains:

- Script: `ninja`
- Domain: `ninja.cryptchat.chat`

That is the separate Ninja application. It is not NyaNinja's runtime and must not be used as a service binding, fallback, deployment target, or source of agent code for NyaNinja unless a future, explicitly approved migration says otherwise.

There must not be a second `agent` or `nyaninja` Worker created as a shortcut. All NyaNinja application routes, chat, WebAgent, Mission execution, game tooling and verification belong behind the canonical NyaNinja Worker and its internal modules/DOs.

## Why the Worker name must not be changed casually

The deployed Worker owns the Durable Object namespaces used by NyaNinja, including:

- `REPAIR_COORDINATOR`
- `NYANINJA_EXECUTION`
- `NYANINJA_REPAIR_SANDBOX`
- `CHAT_RUN_HOST`

These are persistent state boundaries, not disposable deployment details. Creating a new Worker script under the name `nyaninja` does not automatically transfer their existing Durable Object identities or stored data. Keep the current script name until a separate, tested migration plan proves state continuity and rollback.

## Canonical bindings

The Wrangler config is authoritative for resource bindings. The currently deployed production Worker has these binding categories:

- Durable Objects: the four namespaces listed above.
- Static assets: `ASSETS` from `./demo/studio`.
- Browser Rendering: `BROWSER`.
- R2: `GAME_ASSETS` → `nyaninja-game-assets`.
- Worker Loader: `LOADER`.
- Rate limiters: `CHAT_RATE_LIMITER`, `API_RATE_LIMITER`.
- Version metadata: `CF_VERSION_METADATA`.
- Secrets (names only): `XAI_API_KEY`, `XAI_MANAGEMENT_KEY`, `XAI_TEAM_ID`, `RUNNER_RECEIPT_SIGNING_KEY`, `CONNECTION_VAULT_ENCRYPTION_KEY`.
- Optional owner-level fallbacks, never returned to the model or Laboratory: `GITHUB_TOKEN` or `GITHUB_READ_TOKEN`, and `CF_API_TOKEN` / `CLOUDFLARE_API_TOKEN` with `CF_ACCOUNT_ID` / `CLOUDFLARE_ACCOUNT_ID`. Project vault secrets override these fallbacks. Owner GitHub OAuth is also stored as a reusable owner connection for new projects whose access policy allows GitHub.
- Creative production also needs one hosted neural key on this same script: `FAL_KEY` or `VOYAGER_API_KEY`. Those names were absent from the live secret inventory on 2026-12-26.
- GitHub App OAuth also requires `GITHUB_APP_CLIENT_ID` and `GITHUB_APP_CLIENT_SECRET` on this same script. Those values are not interchangeable with secrets on the separate `ninja` or `ngen` Workers.
- Read-only GitHub webhook ingestion requires `GITHUB_WEBHOOK_SECRET` and `GITHUB_STEWARDSHIP_BINDINGS_JSON`. Optional `GITHUB_STEWARDSHIP_STAGE` defaults to `observation`. Installation private keys, if later configured, stay off the HTTP allowlist and must never be forwarded to Laboratory or model code.

The connection vault key is read by the existing `RepairCoordinator` Durable Object from the Worker environment. It is intentionally omitted from the HTTP request-handler allowlist. GitHub App client credentials are forwarded to the HTTP handler because OAuth authorize, callback and token refresh run there.

Never commit secret values. If a secret is rotated, update it on this canonical script and validate the resulting deployment. A vault-key rotation needs a planned re-encryption of stored project credentials before the old key is removed.

## Deployment rules

1. Make application and infrastructure changes in `Neuralwiz/nyaninja`, not another repository.
2. Change `wrangler.jsonc` as the source of truth; do not make dashboard-only binding changes that drift from Git.
3. Deploy only the `main` branch to production, using the repository's existing validated deployment path. Work lands on `main` through one pull request from a short-lived branch. `development` is retained and must not be promoted to the production Worker.
4. Before deployment, run the exact-head CI checks and Wrangler dry-run/build. A main commit that changes no files may pass the deploy gate after GitHub starts no workflow. A documentation-only main commit may pass by binding to the nearest verified ancestor. A commit that changed runtime files may not pass without its own exact-SHA checks.
5. Cloudflare Workers Builds runs `scripts/await-github-ci.mjs` against the GitHub Actions API before bundling. For a **private** repository, configure build secret `NYANINJA_CI_READ_TOKEN` with a fine-grained or classic PAT that can read repository metadata and Actions workflow/check runs. Public repositories work without it; if a token is configured but returns 404, the gate retries briefly and then uses unauthenticated API access when the repository is public. The production deploy command remains exact-commit tagged `wrangler deploy`. Laboratory images are digest-pinned in `wrangler.jsonc` and `container/image-pin.json`; Worker-only changes reuse that verified image instead of rebuilding the Dockerfile. A container source change must update the pin to a newly published digest. Bounded retries for transient registry failures live in `scripts/wrangler-deploy.mjs` for the emergency direct path.
6. After deployment, verify the Worker version, 100% traffic allocation, custom domain, health endpoint, logs/traces and a bounded end-to-end smoke test.
7. Never delete or recreate the canonical Worker, Durable Object namespaces, R2 bucket or rate-limit namespaces as a cleanup shortcut.
8. Do not spend xAI credits in smoke tests unless the test explicitly needs a live model call; cap and record any such call. `npm run mission:live-assignment` starts a paid self-engineering assignment only with `NYANINJA_APPROVE_LIVE_SPEND=2USD`, a `/health` tag equal to `NYANINJA_EXPECTED_SHA`, and a confirmed Mission budget of at most 2 USD. It reports `verified` only for a verified delivery with an intact journal chain.

## Build trigger recovery

Workers Builds currently includes production source, Studio, container, scripts, package and workflow paths, but not `test/**`. A test-only or documentation-only commit can leave production behind a tree whose runtime files already changed, because no new build starts. In that case inspect exact-head CI and existing builds, then manually queue the current main SHA through the existing Worker trigger if no build is active for it. The deploy gate can bind a documentation-only HEAD to its nearest verified ancestor. Preserve `scripts/await-github-ci.mjs`, never retry an obsolete SHA as a substitute, and verify the resulting deployment and `/health` tag. Do not broaden path filters merely to force a release.

## Historical verified Cloudflare snapshot (2026-12-20)

- Scripts present: `ninja`, `ngen`, `nyaninja-repair-control`.
- `nyaninja.cryptchat.chat` → `nyaninja-repair-control` (enabled).
- `ninja.cryptchat.chat` → `ninja` (enabled).
- Canonical NyaNinja Worker has a 100% deployment allocation.
- Wrangler and deployed settings agree on the main binding inventory and the production compatibility date.
- Worker Logs and Traces are enabled; query-string redaction is enabled; automatic invocation payload logging is disabled.
- Production secret names on `nyaninja-repair-control` include `CONNECTION_VAULT_ENCRYPTION_KEY`. `GITHUB_APP_CLIENT_ID` and `GITHUB_APP_CLIENT_SECRET` were not present at this snapshot.

This snapshot is a dated observation, not a substitute for rechecking Cloudflare before a later deployment.
