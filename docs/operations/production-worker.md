# NyaNinja production Worker

This file is the operational source of truth for the production Worker identity. It exists to prevent a second, disconnected "agent" or "nyaninja" Worker from being created by mistake.

## Canonical production identity

- GitHub repository: `Neuralwiz/nyaninja`
- Production branch: `main`
- Wrangler config: `wrangler.jsonc`
- Wrangler script name: `nyaninja-repair-control`
- Entrypoint: `src/runner/worker.mjs`
- Production custom domain: `nyaninja.cryptchat.chat`
- Cloudflare environment: `production`

The Cloudflare script name is a legacy operational identifier, not a separate agent or product. This Worker is NyaNinja. The production domain is attached directly to this script.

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
- Secrets (names only): `XAI_API_KEY`, `XAI_MANAGEMENT_KEY`, `XAI_TEAM_ID`, `RUNNER_RECEIPT_SIGNING_KEY`.

Never commit secret values. If a secret is rotated, update it on this canonical script and validate the resulting deployment.

## Deployment rules

1. Make application and infrastructure changes in `Neuralwiz/nyaninja`, not another repository.
2. Change `wrangler.jsonc` as the source of truth; do not make dashboard-only binding changes that drift from Git.
3. Deploy only the `main` branch to production, using the repository's existing validated deployment path.
4. Before deployment, run the exact-head CI checks and Wrangler dry-run/build. A main commit that changes no files may pass the deploy gate after GitHub starts no workflow; a commit that changed files may not.
5. After deployment, verify the Worker version, 100% traffic allocation, custom domain, health endpoint, logs/traces and a bounded end-to-end smoke test.
6. Never delete or recreate the canonical Worker, Durable Object namespaces, R2 bucket or rate-limit namespaces as a cleanup shortcut.
7. Do not spend xAI credits in smoke tests unless the test explicitly needs a live model call; cap and record any such call.

## Current verified Cloudflare snapshot (2026-12-18)

- Scripts present: `ninja`, `nyaninja-repair-control`.
- `nyaninja.cryptchat.chat` → `nyaninja-repair-control` (enabled).
- `ninja.cryptchat.chat` → `ninja` (enabled).
- Canonical NyaNinja Worker has a 100% deployment allocation.
- Wrangler and deployed settings agree on the main binding inventory and the production compatibility date.
- Worker Logs and Traces are enabled; query-string redaction is enabled; automatic invocation payload logging is disabled.

This snapshot is a dated observation, not a substitute for rechecking Cloudflare before a later deployment.
