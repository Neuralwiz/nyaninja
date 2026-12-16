# Bot Studio and mobile agent experience

## Product direction

NyaNinja should feel like a native-feeling agent workspace, not a conventional website with a chat panel. The primary product objects are persistent specialist Bots and the work they own; chats are the conversational surface for those Bots, not the product's top-level organizing principle.

The experience should combine:
- Grok Bot's persistent, approachable bot roster and mobile handoff model;
- Cursor's bounded specialist delegation, isolated parallel work and reusable skills;
- NyaNinja's defining difference: every meaningful action is policy-bound and every claimed result is tied to verifiable evidence.

Do not copy another product's visual identity or create a separate agent product. This is a new product surface inside the existing NyaNinja Studio and Mission architecture.

## Existing foundations

The following source-backed capabilities already exist:
- Versioned Bot Profiles with role, capability versions, risk ceiling, permissions, workspace scope and independent-review requirement.
- A project-owned durable Bot Registry with owner-authorized create/version/retire routes and immutable profile history.
- Mission plan compilation into a bounded deterministic DAG (up to 24 tasks and four-way parallelism).
- Mission task dispatch through trusted tool bindings, Bot Profile resolution, authorization, durable task state, isolated task snapshots for write tasks and independent verification.
- One Operator/RunJournal authority; SubNinja provides read-only challenge specialists rather than another executor.
- Runtime self-model reports configured profiles and whether their executor/verifier bindings are actually ready.

Relevant implementation: `src/core/bot-profiles.mjs`, `src/core/mission-task-graph.mjs`, `src/core/mission-task-dispatcher.mjs`, `src/core/mission-task-scheduler.mjs`, `src/core/runtime.mjs`, `src/core/durable-object-mission-store.mjs`, `src/runner/worker-api.mjs`.

## Implemented Bot Studio slice and remaining product gaps

The current Bot Studio implementation adds:
- A project-scoped roster backed by the existing Durable Object Bot Registry.
- Owner-authorized profile creation and compare-and-set retirement; each identity/version remains immutable.
- Capability selection only from a fresh runtime self-model that reports an exact executor and independent verifier binding.
- A persisted, project-scoped runtime readiness snapshot with a verified self-model digest and a five-minute freshness window. Future-dated and stale observations are never presented as current.
- A mobile-responsive roster that distinguishes **Körklar · kontrollerad**, **Blockerad** and **Körberedskap okänd**. Registry presence alone never means execution readiness.

The runtime factory persists the self-model from the actual Agent loop into the same project Durable Object. This is an observation, not an authorization token: every task is still rechecked by the Mission dispatcher and policy at execution time.

A Bot Profile remains a bounded task-worker identity, not a separate always-on model loop or a fully independent computer. The next product gaps are Bot detail/conversation continuity, visible task assignment and Mission handoffs, Inbox and Activity views, per-bot cost accounting, real-device PWA behavior, routines/schedules and end-to-end production proof for every configured profile.

A profile must not be shown as ready merely because it exists in the registry. Readiness is derived from the exact profile version, capability profile, tool binding, verifier binding, availability, workspace scope and current runtime configuration. The UI must distinguish:
- Draft: user intent captured, not yet registered/configured.
- Configured: profile version is stored.
- Ready: exact executor and independent verifier are available and policy-compatible.
- Assigned: pinned to a committed Mission task.
- Running: a durable task claim is active.
- Awaiting approval: an owner decision is required.
- Verifying: execution returned, independent verification is pending.
- Verified: the exact result digest passed its verifier.
- Blocked / Unknown: unavailable, policy-denied, stale, expired or ambiguous; never presented as success.

## Information architecture

Keep the primary navigation small and task-oriented:

1. **Bots** — the default home and persistent roster.
2. **Inbox** — approvals, questions, blocked tasks and handoffs requiring the owner's attention.
3. **Activity** — a chronological, filterable record of current and recent Mission work.
4. **Projects** — existing project/workspace context and durable artifacts.

On mobile, use a compact bottom navigation and full-screen views. On desktop, adapt the same information architecture to a restrained left rail and content pane. Avoid a permanently visible right-hand Studio panel on narrow screens.

### Bots home

Each Bot entry should show:
- identity, role and concise purpose;
- live state (ready, working, waiting, blocked or offline/unconfigured);
- current assignment and next expected checkpoint;
- last meaningful artifact/result and its verification state;
- a direct message/continue affordance.

The roster is user-configurable. Suggested starting roles may include Research, Web Operator, Builder, QA/Skeptic and Project Coordinator, but these are templates only: show them as ready only when real registered capabilities, tools and verifiers support them. Do not hardcode a fake catalogue of agents.

### Bot detail

A Bot has one durable identity and a focused home containing:
- conversation with that Bot;
- assigned Missions and task timeline;
- artifacts and receipts it produced;
- approved skills/routines;
- bounded memory/context controls;
- capability, permission, budget and approval settings.

A new conversation should not erase the Bot's identity or project-scoped context. Continuity should resolve through existing Mission, project memory and evidence stores. Do not add a separate bot database, journal or job engine.

### Create/edit a Bot

Use natural language to describe the role, then show a compact policy preview before registration:
- objective and task boundaries;
- exact capability IDs and versions;
- tools and verifier bindings that will be used;
- read/write/external risk ceiling;
- permissions and workspace scope;
- owner approval requirements;
- cost/time limits when the runtime budget contract is implemented.

The model may propose a profile, but only trusted registry/configuration can activate it. Missing bindings should produce a useful Draft/Blocked state with the exact missing requirement, not an apparently functional Bot. Profile changes create a new immutable version; committed Missions stay pinned to their original version/digests.

### Mission and handoff experience

A Bot receives a goal. The Operator decides whether to execute directly or compile a Mission DAG and assign bounded specialist tasks. The user should see:
- the goal and acceptance criteria;
- which Bot owns each task;
- dependencies and parallel work;
- what each worker is currently doing;
- handoffs with source/result digests;
- approvals and budget consumption;
- the verifier's outcome and resulting artifacts.

Bots collaborate through Mission events and explicitly mapped, independently verified task outputs. Do not add unrestricted bot-to-bot chat. Parallel read-only research/review is appropriate; writes to one shared project revision must be isolated or serialized and integrated through the existing CAS/workspace path.

## Mobile-first app experience

The target is a full-screen, installable web app with the visual discipline of a premium mobile program:
- edge-to-edge dark surfaces, restrained depth, precise typography and one quiet brand accent;
- no browser-like page framing, oversized hero sections, marketing cards or noisy dashboard chrome;
- compact top bar showing the current Bot/project and one truthful state;
- persistent bottom composer on conversation screens, with safe-area and iOS keyboard handling;
- thumb-sized controls, deliberate transitions and fast navigation between Bots, Inbox and Activity;
- artifact/result views that open in place and can expand to full-screen;
- a single clear primary action per state.

The current Studio already has useful foundations (Geist typography, dark tokens, safe-area handling and mobile keyboard logic), but its current header/rail/scene split still reads as a web Studio. Recompose it rather than layering a Bot dashboard over it.

### Installable shell

A PWA shell is a practical first step, not a claim that NyaNinja is a native iOS app:
- add a web app manifest, app icons, standalone display mode and iOS home-screen metadata;
- add a carefully scoped service worker for static shell assets only;
- keep missions, credentials, approvals and task state server-authoritative; never cache private project data or execution responses as public shell assets;
- use opt-in web push for important approval/blocked/finished notifications where supported;
- keep execution in Cloudflare/Runner infrastructure, not dependent on the phone staying open.

Background execution, notifications and iOS install behavior must be tested on real devices. A closed mobile app must not be treated as evidence that a task is still running; the UI rehydrates from durable Mission state on return.

## Implementation sequence

### P0 — Truth and readiness (implemented; verify before merge)
- Persist the runtime-derived self-model through the project runtime factory into the same Durable Object.
- Verify its canonical digest before storing readiness and expire observations after five minutes; future timestamps are stale.
- Expose the project-scoped readiness snapshot and bind profile creation to its exact verified capability/executor/verifier records.
- Keep task-time authorization, profile-version pinning and independent verification authoritative; readiness is descriptive only.

### P1 — Bot Studio MVP (first slice implemented)
- Deliver the project roster, owner-authorized create/retire lifecycle and exact capability selection on existing project routes.
- Keep profile creation unavailable without a fresh verified binding.
- Next: profile editing as a new immutable version, profile detail/conversation, and visible Mission assignment/history.
- Add no new execution engine or persistence service.

### P2 — Real autonomous work UX
- Connect Bot assignment, task events, handoffs, approvals and artifacts to the existing Mission event/replay projection.
- Add pause/stop/recovery controls only when their durable cross-process semantics are implemented and tested.
- Add per-bot budget accounting through the existing Mission cost reservation/settlement boundary.

### P3 — App shell and polish
- Recompose Studio into the Bots/Inbox/Activity/Projects information architecture.
- Add the PWA manifest, static shell caching, install flow and opt-in notifications.
- Run desktop and real iPhone browser proofs, including keyboard, safe areas, navigation, reconnect and interrupted Mission recovery.

### P4 — Routines and proactive work
- Add user-authored schedules/routines only after explicit scope, budget, approval, pause and audit contracts exist.
- Reuse the existing Mission scheduler and journal. Never create a second autonomous scheduler or let a routine bypass policy.

## Acceptance criteria

- A Bot shown as Ready has a real, current executor and independent verifier binding.
- Every assigned task is pinned to Bot Profile, capability, tool and verifier versions.
- No Bot can widen its own permissions or approve its own external action.
- A dependency receives only digest-checked output from a passed independent verifier.
- A stopped, expired or ambiguous task never silently replays a side effect.
- Mobile and desktop show the same durable Bot/Mission state.
- Closing the app does not stop cloud work; returning to the app rehydrates state from the server.
- The interface feels like one focused application, not a website with several unrelated panels.


## Guided bot conversations

The Studio's new-chat action opens a guided specialist intake instead of immediately creating an empty conversation. The owner states the goal, optionally pins an active bot profile version, and chooses either the current NyaNinja workspace or a GitHub repository available through the project's verified connection. Multiple GitHub accounts are explicit; the owner may also pin a branch/ref.

For a selected bot, the browser carries the exact profile ID/version with the Mission. The Worker validates the profile and repository snapshot before claiming the Mission run lease, then persists the binding in the initial `mission.accepted` event. Later turns and recovery resolve the binding from the journal rather than trusting browser storage. A new Mission must select an active profile; an already-bound Mission may continue using its exact immutable version after that profile is superseded or retired. Missing or mismatched bindings fail closed. The runtime self-model and Mission compiler remain the execution authority: a profile selection is not itself proof of readiness or permission.

For a selected GitHub repository, the Worker stores and verifies a project-scoped snapshot manifest and exact commit SHA. **This is not yet a source checkout.** Until a complete, verified materialization receipt exists, the Worker puts that Mission in server-enforced planning/research-only mode. Workspace reads/writes, terminal, browser, build and Mission execution tools are denied; a prompt alone is not used as the security boundary. The UI and first message state this limitation explicitly.


The Mission journal is the source of truth for this binding. A retry or reconnect cannot replace its selected profile or repository with a different browser-supplied context, and a context validation failure occurs before a new execution lease is claimed.

The remaining repository integration step is a bounded, staged importer that fetches the exact pinned blob set, classifies text and binary assets, enforces workspace limits and protected-path policy, and records an all-or-nothing materialization receipt before any execution capability can be enabled. Do not remove the planning-only guard until that receipt is verified against the snapshot manifest and active workspace revision.
