# Owner workspace and cross-device continuity

Status: live on `nyaninja.cryptchat.chat`. Two browser contexts paired on 2026-12-21, shared both project lists, opened each other's projects, and kept the same projects after close and reopen. Until two devices are paired they still have separate workspaces.

## Problem

Studio previously minted `projectId` and `projectAccessKey` in each browser's `localStorage`, and kept the project list only in that browser. Phone and computer therefore opened different Durable Object projects even though chats, games, assets and project memory were already stored on the server.

NyaNinja production is not behind Cloudflare Access. There is no account login that can identify the same owner on two devices.

## Decision

Reuse the existing `RepairCoordinator` Durable Object namespace. Do not add a second project registry, journal, Mission engine or asset store.

- Each browser project remains authorized by its existing project key.
- An owner workspace, stored in the same coordinator class under `owner-workspace-v1:<id>`, becomes the server-side list of those projects.
- Project keys are encrypted with the existing `CONNECTION_VAULT_ENCRYPTION_KEY` and returned only to an authenticated workspace session.
- A claimed project is bound to one workspace. A second workspace cannot take it over.
- Pairing or a recovery key joins another device to the same workspace and merges both project lists. Local browser storage is read and updated; it is never cleared as a repair step.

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

1. First visit creates a workspace session cookie and claims every local project whose key still opens that project.
2. The owner opens **Synka enheter** in the project rail and can show an 8-character pairing code, valid for 10 minutes. A newly created workspace shows its recovery key once so it can be saved.
3. The other device enters the code. Its local projects are merged into the surviving workspace. The code is claimed for that merge, and the same device can retry the same code until the merge settles.
4. Each project rebind must succeed before the source workspace is marked merged. Until then the source session still opens every project in the merge.
5. If cookies are lost, the recovery key issued at workspace creation opens the same workspace. A failed recovery merge returns an error and leaves the current workspace session in place.

A workspace holds at most 256 projects. Claim and merge report `OWNER_WORKSPACE_PROJECT_LIMIT` instead of dropping projects. Studio keeps the full local project list and never clears browser storage as a repair step.

Pairing completion is covered by the existing `/v1/` API rate limit of 120 requests per minute, plus a pairing-failure limit of 8 unknown codes per client in 10 minutes. Project keys are encrypted with `CONNECTION_VAULT_ENCRYPTION_KEY`.

A paired browser that already has local projects still opens the shared active project and conversation. A leftover conversation link from that browser is replaced with the shared conversation, and the device does not publish its previous local mission over the workspace while it is still opening. Opening that conversation only reads the Mission journal and follows a live run when the server is already running it. It does not start a new paid run.

While a device is idle, it follows the shared active conversation, including messages, planning, verified results and pending owner decisions that are already stored on that Mission. A device that is sending, following a live run, or typing a draft stays on its current view until that action finishes.

Disconnecting a device removes that browser's workspace session. The disconnected browser keeps the projects already stored on it and stops receiving the shared workspace. Project keys stay bound to the same workspace, so another workspace still cannot take those projects.

Until two devices are paired, they still have separate workspaces. Pairing is required because the public site has no owner login.
