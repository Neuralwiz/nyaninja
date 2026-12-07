# Integration Setup Agent

## Product behavior

The web agent should be able to set up, diagnose, repair and operate NyaNinja's supported integrations through ordinary chat. The user should be able to say, for example:

- "Connect my GitHub and let NyaNinja work on FrankStudio."
- "Fix the GitHub OAuth callback."
- "Check why Cloudflare deploy access is failing."
- "Give this project read access to this repository."
- "Rotate the expired integration credential."

This is a capability of the existing Operator and Webagent, not a separate setup bot. Every setup action belongs to the same Mission, uses the existing ToolRegistry and journal, and follows the same authorization and evidence rules as repository repair.

The agent is responsible for discovering the current configuration, explaining the precise missing prerequisite, preparing supported changes, initiating official consent flows, verifying provider identity/scopes, and repairing configuration where the platform has granted the required authority.

## Important distinction: credentials are not all the same

The agent must distinguish four kinds of access:

1. **User authorization:** OAuth consent or GitHub App installation. This establishes what the user permits NyaNinja to access.
2. **Platform application credentials:** OAuth client secrets, GitHub App private keys and webhook secrets. These belong to the NyaNinja platform owner and must be provisioned into the platform's secret manager.
3. **Short-lived provider credentials:** OAuth access/refresh tokens and GitHub installation tokens. These are minted server-side, scoped, rotated or refreshed, and never shown to the model or user-facing tool output.
4. **Project grants:** explicit permission for a connected account/installation to access a selected project and repository. A connected account must not implicitly grant every project access to every repository.

"Fetch keys" must never mean scraping browser storage, reading arbitrary environment variables, extracting secrets from a user's machine, searching repository files for credentials, or printing tokens into chat. The agent can obtain provider credentials only through official OAuth/App flows and a server-side credential broker. It may inspect whether a required platform secret is present, but may only expose its configured/missing state, version metadata and rotation status—not its value.

## Setup and repair lifecycle

1. **Understand intent.** Resolve provider, account, target project/repository, requested operation and minimum capabilities.
2. **Inspect current state.** Read the connection registry and non-secret platform configuration status. Do not assume a configured client is a working connection.
3. **Build a dependency graph.** Distinguish prerequisites that NyaNinja can perform from steps requiring the platform owner or account holder. Report blockers with exact callback URLs, app settings, scopes and affected environment.
4. **Prepare configuration.** Validate callback URL, issuer, redirect URI, state-store availability, encryption key availability/version, requested scopes, provider app identifiers and deployment environment. Detect drift without printing secret values.
5. **Obtain authority.** Start a short-lived, single-use, CSRF-protected OAuth or GitHub App installation flow. The user completes consent at the provider. The platform owner separately provisions platform-level app secrets through the official secret manager.
6. **Store securely.** Exchange authorization codes server-side. Encrypt refresh/access credentials in the existing credential vault or account-scoped successor. Tokens never enter model context, terminal environment, Browser Run, logs, receipts, or client storage.
7. **Verify.** Resolve provider identity, installation/account, repository selection, actual granted scopes, expiry/refresh and a read-only API health check. A successful callback alone is not "connected".
8. **Grant.** Bind the provider identity to the intended project with a narrow explicit grant. Repository selection is explicit.
9. **Operate.** Register provider adapters in the existing ToolRegistry. Every read/write/deploy action has a capability, risk, approval policy, idempotency key and Mission receipt.
10. **Repair and recover.** Diagnose expired/revoked credentials, callback mismatch, scope drift, missing secrets, key rotation and provider outages. Retry safe idempotent steps; require fresh user consent where authorization was revoked or expanded.
11. **Revoke.** Revoke provider grants/tokens where supported, delete encrypted credential records and record a non-secret revocation receipt.

## What the agent may do autonomously

When the relevant provider connection and authority already exist, the agent can:

- inspect provider configuration and connection health;
- identify callback, scope, expiry and permission mismatches;
- update supported non-secret configuration and callback routes;
- configure Worker bindings and secret *names*;
- write/repair integration code and tests in an isolated candidate workspace;
- use the connected Cloudflare provider adapter to apply approved account-level configuration changes;
- initiate OAuth consent and GitHub App installation links;
- verify resulting account identity, repository visibility and read-only access;
- create narrowly scoped project grants;
- repair deployment configuration after explicit environment selection and approval.

## What still requires a human or platform owner

The agent must not pretend it can bypass external trust boundaries. The following actions require the relevant person or an already authorized provider capability:

- creating/registering a GitHub App or Cloudflare OAuth client where the provider requires an owner;
- approving OAuth consent and GitHub App installation/repository selection;
- supplying or generating platform-owner app secrets/private keys through the official provider console/API;
- authorizing changes to account-wide scopes or organization policies;
- approving production secret replacement, production deployment, data migrations or destructive changes.

The agent should make these steps low-friction: open the exact official provider page, state the precise field/value to configure, wait for the user to finish, then verify the result through provider APIs. It must not ask the user to paste a private key or token into chat. If a provider only reveals a secret once, use the platform's secure secret-input/provisioning flow; do not capture it in browser screenshots, DOM text, model context or chat history.

## Secret management contract

- Platform secrets are managed by Cloudflare Worker secret bindings or another explicitly approved secret manager, never project source files.
- Runtime code receives only the specific binding it needs. No generic "dump all env" tool is allowed.
- A setup audit returns booleans and safe metadata: configured, key version, last rotation, provider identity, granted scopes, expiry, health status and missing prerequisites.
- Secret values are write-only from the agent's perspective. The agent can request a user-approved replacement or generate a new provider credential through an official API where supported, then write it directly to the secret manager without returning it.
- Rotation is staged: create new credential, store new version, verify provider health, switch consumers, verify again, then revoke old credential. Never delete the only working key before the replacement is proven.
- Every secret mutation is explicit, environment-bound and audited without recording secret values.

## Required platform architecture

- A verified account principal and session, separate from the current project-owner key.
- GitHub App installation flow and Cloudflare OAuth authorization-code flow.
- One-time OAuth state storage bound to principal, provider, callback and expiry.
- A credential broker and versioned encrypted account-scoped vault; the current project-scoped AES-GCM vault is only a storage primitive and is not sufficient account identity.
- Provider adapters in the existing ToolRegistry.
- Cloudflare deployment/secret-manager adapter with environment allowlists and approval gates.
- Connection UI driven by live server state, not static status labels.
- Integration setup receipts correlated with the existing Mission journal.

## Delivery sequence

### Phase 1 — Identity and safe setup diagnostics
Implement account principal/session, one-time OAuth state, secret-presence diagnostics and a read-only integration audit. Prove tenant isolation and ensure no secret values appear in model output, receipts or logs.

### Phase 2 — GitHub
Register the platform GitHub App, implement install/callback/token broker, repository selection, least-privilege grants and read-only repository health checks. Connect this to external repository import.

### Phase 3 — Cloudflare
Register the platform OAuth client, implement authorization/callback/refresh/revoke, account/zone/Worker discovery and a read-only health check. Add narrowly scoped account operations and separately approved secret/deploy mutations.

### Phase 4 — Agent-operated repair
Teach the existing Webagent to diagnose and repair supported OAuth and integration configuration failures using the adapters. It may make code/config changes in the isolated Workspace and validate them before promotion. It must stop at human consent or owner-secret provisioning boundaries.

### Phase 5 — Proof
Test callback forgery, replayed state, cross-principal access, cross-project grants, revoked/expired tokens, scope escalation, secret leakage, key rotation failure, provider outage, wrong environment, and production approval bypass. Run an end-to-end GitHub import/repair using an external repository before claiming the capability is ready.

## Current implementation boundary

As of the current code baseline, NyaNinja has the existing Operator/ToolRegistry, Browser Run, persistent Linux execution container, project Durable Object and Mission journal, plus a project-scoped AES-256-GCM credential storage primitive. It does not yet have a verified global account principal, OAuth callback/state implementation, GitHub App or Cloudflare OAuth client owned by the platform, provider credential broker, or live GitHub/Cloudflare provider adapters inside NyaNinja.

Therefore the Webagent cannot yet repair its own missing OAuth bootstrap end-to-end. The first implementation milestone is account identity and safe setup diagnostics; do not mark integrations connected until real provider health checks succeed.
