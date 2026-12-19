# NyaNinja Studio

The Studio is the dependency-free web app served by the `nyaninja-repair-control` Worker at `nyaninja.cryptchat.chat` (Workers static assets, this folder). The shell and visual system live here. `studio.js` owns the current conversation and streaming lifecycle; `chat/chat.css` contains the conversation-specific presentation layer:

| File | Role |
| --- | --- |
| `index.html` | The shell: header, stage, conversation column and composer. |
| `studio.css` | Shared tokens, graphite surfaces, controls and responsive layout. |
| `experience.css` | Conversation typography, header, entry screen and responsive composer. |
| `studio.js` | Chat streaming, turn view, build board, libraries, preview and recovery. |
| `credits.js` | The xAI balance chip, per-mission cost and the visible Stoppa in the header. |
| `creative-studio.js` | In-chat visual editor, project asset imports and animation preview. |
| `fonts/` | Self-hosted Geist and Geist Mono (SIL OFL 1.1, see `fonts/OFL.txt`). |

## Layout

- **Header** — menu toggle, a new chat shortcut, the current project's name, the Studio button and the one global state pill. The active-run Stoppa action remains in the header; usage and balance live with project tools.
- **Chats & projects menu** — a temporary overlay drawer at every viewport size. It starts closed, dims the background and never reserves width from the conversation. Ny chatt, search, project history and other projects sit above Mina spel; connections, import, project memory and new project are grouped under Projektverktyg. Opening a conversation closes the drawer and continues it in place. Deleting asks "Radera för alltid?" and sends `DELETE /v1/projects/:id/missions/:missionId`, which erases the conversation on the server (messages, events, attached images, permits, its runs' journal chains, checkpoints and tool records); project files and saved games stay. A running conversation is refused.
- **Conversation** (centre) — the home screen for a new chat, then the transcript: text interleaved with folded work summaries, a live work line with its real steps, and the composer. The start screen puts optional shortcuts below the input. They only fill the composer. The keyboard and active transcript hide them.
- **Visual HTML cards** — a complete fenced `html` response is rendered inline as a responsive preview card, with a source toggle and copy action. The preview runs in an opaque-origin sandbox: local inline interactions are allowed, while network requests, external scripts, forms, nested frames and top-level navigation are blocked by sandbox/CSP. Draft streaming shows a lightweight placeholder; the iframe is created only for the completed answer.
- **Studio** (right panel) — the running game in a sandboxed iframe, the live build board while a game is being built, and Förlopp (the plan and what the session used). Opens by itself when it has something to show and stays closed once closed; the header's Studio button toggles it. On phones it covers the screen only when asked for, and the button gets a dot when there is news.

## Design system

`studio.css` is the single v5 Lantern design system. The chat experience uses the same tokens and adds a focused activity layer in `chat/chat.css`; refinements should update the existing component rules rather than append competing overrides. Reduced-motion handling remains last.

- **Tokens first.** Cool graphite surfaces (`--ink-0…4`), restrained neutral text (`--text-1…4`), one periwinkle accent (`--accent`) and semantic states (`--ok`, `--warn`, `--bad`). The accent is used sparingly for the brand, primary action and active state; semantic colours are reserved for actual status.
- **Each component is defined once.** Breakpoints change tokens or layout only. `test/studio-layout.test.mjs` enforces one base rule per core selector and reserves `!important` for `[hidden]` and reduced motion.
- **Layout contract.** The chat remains the main surface at a `--chat-max` reading width. The history drawer overlays it without changing its dimensions; the Studio panel remains a separate right-side workspace on wide screens and a full-screen surface on phones. Studio opens by itself for a game, a build or a plan and stays closed once closed.
- **Truthful UI.** Every status comes from a streamed event or the journal. Nothing on the build board is timed, estimated or simulated.

## Verification

- `npm test` — markup, script and stylesheet contracts.
- `npm run studio:browser-smoke` — real Chromium at desktop, laptop, tablet, short landscape, phone and compact phone: no overflow, touch targets, menu and Studio panel interactions; screenshots in `artifacts/studio-layout/`.
- `npm run studio:chat-state-smoke`, `studio:build-board-smoke`, `studio:no-autospend-smoke`, `studio:mobile-keyboard-smoke`, `studio:chats-menu-smoke` — conversation states, the live build board, "nothing paid starts by itself", the iOS keyboard, and the chats menu (open, continue, delete, refusal while running, other projects, phone drawer).

## Boundaries

- A preview opening, a canvas capture or a finished chat turn is not proof that a game is playable; gameplay status comes from the playtester's claim ledger.
- The preview screenshot bridge runs inside project content and is diagnostic, not evidence.
- Project IDs and keys are generated in this browser. They scope access to a project; they are not user accounts.
- A static file server can show the shell, but chat, projects and previews need the Worker.

## Creative Studio

The in-chat Creative Studio is an optional visual workspace launched from the chat composer. It provides a lightweight SVG canvas with editable vector layers and imported project PNG layers; per-layer positioning and size; float, spin, pulse and fade motion presets; a scrub-able timeline; loop and duration controls; and animated SVG / PNG export.

- Compositions are stored as a versioned JSON document at `data/creative-studio/composition.json` in the active project's existing Durable Object workspace. The authenticated `GET/PUT /v1/projects/:id/creative-studio/composition` route uses the project access cookie and SHA-256 compare-and-swap; every save becomes a normal workspace revision with immutable prior versions. A stale tab receives a conflict instead of overwriting newer work. Browser local storage is only an offline recovery cache and is never reported as a successful project save.
- The prompt field lets the user describe the intended visual result. **Skapa med NyaNinja** prepares that description and the editable SVG source in the existing chat composer. When the owner sends it, the project agent is instructed to use the production asset tools: inspect the project budget and inventory, generate cohesive assets with one art direction, compile bound animation frames with `game_asset_sequence`, wire the resources into the actual game and verify them with `project_build` and Browser Run. The editor does not call the image model directly; the existing project agent owns the paid generation, storage and verification steps.
- The editor itself does not call the image model. The project agent owns paid generation, budget reservations, storage, hashes and verification. When the agent publishes an asset pack, its images appear in the chat gallery and Creative Studio's project library; selecting one imports it as an image layer that can be positioned and animated. Frame-accurate game animation still uses verified `game_asset_sequence` descriptors wired into the actual game source; the editor does not pretend a motion preset is a verified game animation.
- Exported SVG preserves per-layer motion as SVG animation. PNG is a static raster export. The editor respects the device's reduced-motion preference.


### Conversation verification

The checklist belongs to the turn and stays visible when activity groups close. The stream reuses completed Markdown blocks and updates open code blocks in place. Copy and wrap act on the current code. A final answer can replace the whole draft. Run `npm run studio:chat-state-smoke` with the default viewport and with `STUDIO_SMOKE_VIEWPORT=390x844`. The browser uses scripted responses, including split code and correction, with no paid model calls. Compare `reading.png` and `research-done.png` in `artifacts/studio-chat-state/`. Physical iOS keyboard and VoiceOver review remains a manual follow-up.
