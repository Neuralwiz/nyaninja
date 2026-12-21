# Owner workspace and cross-device continuity

Status: implemented in this candidate. Production still serves the pairing workspace until this change is deployed. Existing project Durable Objects, Mission journals, games, assets and chats stay in place.

## Problem

Studio previously minted `projectId` and `projectAccessKey` in each browser's `localStorage`, and kept the project list only in that browser. Phone and computer therefore opened different Durable Object projects even though chats, games, assets and project memory were already stored on the server.

NyaNinja production is not behind Cloudflare Access. Pairing codes joined devices, but they were a manual sync step.

## Decision

Reuse the existing `RepairCoordinator` Durable Object namespace. Do not add a second project registry, journal, Mission engine or asset store.

- Each browser project remains authorized by its existing project key.
- An owner workspace, stored in the same coordinator class under `owner-workspace-v1:<id>`, becomes the server-side list of those projects.
- Project keys are encrypted with the existing `CONNECTION_VAULT_ENCRYPTION_KEY` and returned only to an authenticated workspace session.
- A claimed project is bound to one workspace. A second workspace cannot take it over.
- One owner account is enrolled with a passkey. After enrollment, a new device signs in with that passkey and opens the same workspace. Pairing codes are retired.
- Until the owner enrolls, existing workspace cookies keep working so current projects are not locked out. Enrollment is allowed only from a workspace that already has claimed projects.
- After enrollment, an unauthenticated visitor cannot create or open the owner workspace.
- Local browser storage is read and updated; it is never cleared as a repair step.

## Continuity

| Surface | Authority after sign-in |
|---|---|
| Conversations | Existing project Mission journal |
| Game library | Existing per-project saved games, listed from the workspace project set |
| Assets | Existing per-project asset inventory, shown for every claimed project |
| Active work | Existing Mission checkpoint and journal on the shared project; a signed-in device opens the workspace's last confirmed project and conversation |
| Project memory | Existing per-project memory store |
| Settings | Workspace settings record, currently the rail open/closed preference |
| Live updates | Studio polls the workspace and, while idle, follows the shared conversation and any live run already hosted for that Mission |
| Conflicts | Project file writes keep compare-and-swap; workspace title/settings writes use revision checks; a project is never deleted by sync |
| Concurrent chat | The existing Mission run lease and live-run host accept one active run. A second device follows that run instead of starting another |
| Missions after close | The existing `CHAT_RUN_HOST` keeps an already started run alive after the browser closes |
| Devices | Each signed-in browser is a workspace session. Sign-out revokes that browser's session |

## Account join

1. First visit, before enrollment, creates a workspace session cookie and claims every local project whose key still opens that project.
2. When that workspace has projects, Studio asks the owner to create a passkey. The passkey is stored on the existing workspace directory Durable Object.
3. A new device signs in with the passkey. If that browser still has a leftover local workspace, those projects are merged into the owner workspace before the owner session is issued.
4. Each project rebind must succeed before the source workspace is marked merged. Until then the source session still opens every project in the merge.
5. If a leftover recovery key is used after enrollment, it can merge into the owner workspace only as part of signing in; it does not open a second private workspace for a visitor.

A workspace holds at most 256 projects. Claim and merge report `OWNER_WORKSPACE_PROJECT_LIMIT` instead of dropping projects. Studio keeps the full local project list and never clears browser storage as a repair step.

Passkey challenges live for five minutes and are consumed once. At most eight passkeys can be enrolled. Project keys stay encrypted with `CONNECTION_VAULT_ENCRYPTION_KEY`.

A signed-in browser that already has local projects still opens the shared active project and conversation. A leftover conversation link from that browser is replaced with the shared conversation, and the device does not publish its previous local mission over the workspace while it is still opening. Opening that conversation only reads the Mission journal and follows a live run when the server is already running it. It does not start a new paid run.

While a device is idle, it follows the shared active conversation, including messages, planning, verified results and pending owner decisions that are already stored on that Mission. A device that is sending, following a live run, or typing a draft stays on its current view until that action finishes.

Sign-out removes that browser's workspace session. The signed-out browser keeps local project ids already stored on it and stops receiving the shared workspace until the owner signs in again. Project keys stay bound to the owner workspace, so another workspace still cannot take those projects.
