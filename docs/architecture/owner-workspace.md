# Owner workspace and cross-device continuity

Status: the same owner workspace opens on every device that passes Cloudflare Access. Pairing codes and owner-held recovery keys are no longer the login.

## Problem

Studio previously minted `projectId` and `projectAccessKey` in each browser's `localStorage`, and kept the project list only in that browser. Phone and computer therefore opened different Durable Object projects even though chats, games, assets and project memory were already stored on the server.

Production `nyaninja.cryptchat.chat` is a Cloudflare Access application. The only identity provider is One-Time PIN, and the only allow policy is `neuralviz@outlook.com`. `/health` stays public through a separate bypass application. The Worker accepts that login only after the `Cf-Access-Jwt-Assertion` signature, audience, issuer and email match.

## Decision

Reuse the existing `RepairCoordinator` Durable Object namespace. Do not add a second project registry, journal, Mission engine or asset store.

- Each browser project remains authorized by its existing project key.
- An owner workspace, stored in the same coordinator class under `owner-workspace-v1:<id>`, becomes the server-side list of those projects.
- Project keys are encrypted with the existing `CONNECTION_VAULT_ENCRYPTION_KEY` and returned only to an authenticated workspace session.
- A claimed project is bound to one workspace. A second workspace cannot take it over.
- The verified email is stored only as a hash in the existing owner-workspace directory. That hash points at one workspace id. A browser that already has this workspace's cookie keeps it; a browser with a different workspace is merged into it. Local browser storage is read and updated; it is never cleared as a repair step.

## Continuity

| Surface | Authority after sync |
|---|---|
| Conversations | Existing project Mission journal |
| Game library | Existing per-project saved games, listed from the workspace project set |
| Assets | Existing per-project asset inventory, shown for every claimed project |
| Active work | Existing Mission checkpoint and journal on the shared project; a paired device opens the workspace's last confirmed project and conversation |
| Project memory | Existing per-project memory store |
| Settings | Workspace settings record, currently the rail open/closed preference |
| Live updates | Studio polls the workspace and, while idle, follows the shared conversation and any live run already hosted for that Mission |
| Conflicts | Project file writes keep compare-and-swap; workspace title/settings writes use revision checks; a project is never deleted by sync |
| Concurrent chat | The existing Mission run lease and live-run host accept one active run. A second device follows that run instead of starting another |
| Devices | Each paired browser is a workspace session. The owner can disconnect one device; the others keep the same projects |

## Device join

1. Cloudflare Access sends a one-time PIN to `neuralviz@outlook.com`. The Worker verifies the resulting assertion.
2. The first verified browser that already holds a workspace cookie binds that workspace to the email hash. A browser with no cookie opens the bound workspace, or creates it once when none exists.
3. A browser that still holds a different workspace cookie is merged into the bound workspace. Each project rebind must succeed before the source workspace is marked merged.
4. The session cookie continues the same workspace. A new device does not need a pairing code or a recovery key; the next Access login resolves the same workspace id.
5. While Access is not configured in the process environment, the previous cookie session remains available for local tests. Production sets `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`, and then pairing and recovery routes answer `410`.

A workspace holds at most 256 projects. Claim and merge report `OWNER_WORKSPACE_PROJECT_LIMIT` instead of dropping projects. Studio keeps the full local project list and never clears browser storage as a repair step.

Project keys stay encrypted with `CONNECTION_VAULT_ENCRYPTION_KEY`. The old pairing and recovery routes remain in the local test path and stay rate limited there. Production answers those routes with `410` once Access is configured.

A paired browser that already has local projects still opens the shared active project and conversation. A leftover conversation link from that browser is replaced with the shared conversation, and the device does not publish its previous local mission over the workspace while it is still opening. Opening that conversation only reads the Mission journal and follows a live run when the server is already running it. It does not start a new paid run.

While a device is idle, it follows the shared active conversation, including messages, planning, verified results and pending owner decisions that are already stored on that Mission. A device that is sending, following a live run, or typing a draft stays on its current view until that action finishes.

Disconnecting a device removes that browser's workspace session. The disconnected browser keeps the projects already stored on it and stops receiving the shared workspace. Project keys stay bound to the same workspace, so another workspace still cannot take those projects.

Every device that passes the same Access login opens this workspace and its last confirmed project. Disconnecting a device removes that browser's session cookie. The projects stay on the workspace.
