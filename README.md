# NyaNinja

NyaNinja is an autonomous engineering system in development. Its purpose is to help an owner research, understand, build and repair real projects, then verify the exact result with evidence.

The system is built around **one Operator, one Mission/task model, policy-governed capabilities and one evidence lineage**. Research, browser interaction, project editing, execution and verification are capabilities within NyaNinja—not separate agents with competing state, journals or schedulers.

> **Current focus (aligned 2026-12-25):** finish one Autonomous Engineering Core—intent, project identity, planning, tools, terminal/GitHub/WebAgent execution, independent verification, recovery and durable memory. Creative construction, web production, repository stewardship and application intelligence use that same core. Robotics and new specialist surfaces stay paused unless required for shared runtime health. Existing code and project data stay preserved. See [Engineering core focus](docs/strategy/engineering-core-focus-2026-12-21.md).

> **Implementation status matters:** this repository contains working foundations and connected vertical slices, alongside adapters, prototypes and planned integrations. A module existing or a test passing does not by itself mean the capability is enabled in production.

## What NyaNinja is building

- **Chat-first engineering Operator:** a fast, minimal conversation surface over durable Missions. The owner should not need to understand the internal infrastructure.
- **WebAgent:** public web research, source reading and browser interaction through bounded tools.
- **Project workspace:** project-scoped files and revisions, with durable storage when the required Cloudflare bindings and configuration are present.
- **Mission execution:** typed plans, policy authorization, task identity, leases, receipts and verification boundaries. Availability depends on trusted capability and executor bindings.
- **Autonomous code development:** repository inspection, terminal work, GitHub integration, adaptive planning, persistent working memory, stuck detection, resume after interrupt and independent verification.
- **Evidence and safety:** hash-bound receipts, explicit uncertain states, protected evaluation surfaces and owner approval for consequential actions.
- **Preserved specialist slices:** game, asset, finance and related modules remain in the repository as earlier proving grounds; they are not the active expansion target while the engineering core is unfinished.

See the [engineering core focus](docs/strategy/engineering-core-focus-2026-12-21.md), the [mission and collaboration charter](docs/strategy/mission-and-collaboration-charter.md), the [autonomous development north star](docs/strategy/autonomous-development-north-star-2026-12-24.md) and the [autonomous engineering integration plan](docs/architecture/autonomous-engineering-integration-plan.md) for direction and acceptance criteria. Those documents describe intended progression; they do not override the current code or deployment state. The north star does not replace the active engineering-core queue.

## Architecture principles

1. **One source of truth.** One Operator and Mission identity; no parallel agent loop, task engine, journal, project registry or memory store.
2. **Policy below the model.** Prompts suggest actions; executable policy and adapters authorize them.
3. **Evidence before status.** A tool call, model statement, screenshot or successful build is not automatically proof of a correct result.
4. **Fail closed on uncertainty.** Missing, stale, contradictory or unbound evidence remains `not_run`, `unknown` or `needs_human`.
5. **Exact artifact identity.** Plans, workspace snapshots, executions and verification must bind to the relevant revision or digest.
6. **Human control.** Production deployment, destructive actions and consequential external side effects require explicit authorization.
7. **Reuse before duplication.** Extend NyaNinja's existing contracts and adapters instead of creating another subsystem.

The [ecosystem source-of-truth](docs/architecture/ecosystem-source-of-truth.md) defines repository ownership and cross-project reuse rules.

## Current implementation boundaries

The following distinctions are important when evaluating the repository:

| Area | Current boundary |
|---|---|
| Chat / WebAgent | Worker-backed chat and research/browser tool paths exist in code. Live provider use depends on configured credentials, limits and deployment. |
| Durable project state | Durable Object-backed workspace, Mission and journal adapters exist; some paths intentionally fall back or remain unavailable without trusted bindings. |
| Mission and task execution | Core state, plan and scheduler contracts exist. Full production dispatch, recovery, verifier and runner provisioning are not universal. |
| Repository observation | Signed GitHub webhooks can become durable observations. Stewardship defaults to read-only; observation-derived Mission admission stays disabled until owner policy raises the stage. |
| Build and repair | Controlled build and repair proof paths exist. They do not imply unrestricted autonomous modification of arbitrary repositories. |
| Browser/game verification | Browser and game proof workflows exist for defined paths and fixtures. A preview or screenshot alone is not independent verification. |
| Security approvals | Write-scope and signature-verification primitives exist. They are not a complete sandbox, key-management service or universally wired production promotion gate. |
| Reality / video analysis | Analysis contracts and prototypes exist; do not describe them as a connected general-purpose game engine or live video system. |
| Application control | Structured application tools exist on the existing Operator and Linux computer. Blender is the first headless integration. Creative observation, revision-bound evidence and targeted repair extend that path. Organic production uses the existing Creative Compute Fabric when neural providers are authorized, and fails closed otherwise. Ordinary-chat acceptance, live neural geometry, Studio delivery and production deploy remain unverified until separately run. See [Universal Application Intelligence](docs/architecture/universal-application-intelligence-v1.md) and [Creative construction intelligence](docs/architecture/creative-construction-intelligence-v1.md). |

For the exact contract and maturity of a subsystem, use its linked architecture or experiment document and inspect the implementation/tests for the current commit.

## Repository and production

- **Repository:** [Neuralwiz/nyaninja](https://github.com/Neuralwiz/nyaninja)
- **Production branch:** `main`
- **Cloudflare Worker:** `nyaninja-repair-control`
- **Production URL:** [https://nyaninja.cryptchat.chat](https://nyaninja.cryptchat.chat)
- **Worker entry point:** `src/runner/worker.mjs`
- **Runtime:** Node.js `>=22.18` for local development and tests; production runs on Cloudflare Workers.

The Worker script name is a legacy operational identifier for NyaNinja, not a second product. Do not rename it or create another NyaNinja/agent Worker as a shortcut. Its Durable Object namespaces hold persistent state.

Read [Production Worker](docs/operations/production-worker.md) before changing Cloudflare resources. The current Wrangler configuration is `wrangler.jsonc`.

## Development

Install dependencies and run the required test suite:

```bash
npm install
npm test
```

Useful focused workflows:

```bash
npm run repair:acceptance
npm run experiment:001
npm run game:browser-proof
npm run web:product-reality-proof
npm run web:adaptive-product-proof
node scripts/check-syntax.mjs
```

Some workflows require additional local tools, credentials, browser support or environment configuration. A test skipped because a prerequisite is missing is not evidence that the corresponding integration works.

Follow [Fast, safe development and verification](docs/architecture/development-fast-lane.md) for test tiers, the main/development branch contract, Browser Proof scope and release checks. Read [AGENTS.md](AGENTS.md) before making repository changes and [SECURITY.md](SECURITY.md) before changing execution, permissions, secrets, approvals or promotion.

## Deployment

A push to `main` is the normal Cloudflare Workers Builds deployment path, gated by the exact-commit CI checks. Documentation-only changes intentionally do not create a new Worker version. Test-only fixes may also be excluded by Workers Builds path filters; see the production operations contract for exact-commit recovery.

Use the repository's deployment verifier after a code deployment:

```bash
node scripts/deploy.mjs
```

The emergency direct path is guarded and should be used only when the normal Workers Builds path is unavailable:

```bash
node scripts/deploy.mjs --direct
```

Never deploy from a stale checkout or bypass the release gates. After deployment, verify the live `/health` commit tag and a representative application smoke test. See [Production Worker operations](docs/operations/production-worker.md).

## Documentation

Keep the documentation set small and authoritative:

- [AGENTS.md](AGENTS.md) — engineering rules, repository ownership and contributor workflow.
- [ARCHITECTURE.md](ARCHITECTURE.md) — system-wide invariants and documentation authority.
- [SECURITY.md](SECURITY.md) — security boundaries, enforced controls, known gaps and vulnerability reporting.
- [Production Worker operations](docs/operations/production-worker.md) — canonical Cloudflare resources, bindings and production checks.
- [Development and verification](docs/architecture/development-fast-lane.md) — CI, test tiers and release gates.
- [Mission task execution](docs/architecture/mission-task-execution.md) — the detailed contract for the Mission scheduler and verified task lifecycle.
- [Assessment audit 2026-12-24](docs/strategy/assessment-audit-2026-12-24.md) — dated evidence-bound review of the 2026-12-24 assessment against inspected SHAs; not live status.

Other files under `docs/` are focused technical references, dated audits or design proposals—not additional top-level sources of truth. Their stated audit date and source commit matter; older snapshots must not be used as live status. Keep a reference only while it explains a distinct implementation or acceptance contract, and update it in place rather than creating another document.

NyaNinja's status must be reported against the exact commit, checks, bindings and live deployment evidence—not inferred from this overview.
