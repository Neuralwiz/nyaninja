# NyaNinja Studio

The Studio is the dependency-free web app served by the `nyaninja-repair-control` Worker at `nyaninja.cryptchat.chat` (Workers static assets, this folder). The shell and visual system live here.

| File | Role |
| --- | --- |
| `index.html` | The shell: header, stage, conversation column and composer. |
| `studio.css` | Shared tokens, shell, conversation, composer, context and responsive layout. |
| `studio.js` | Chat streaming, turn view, build board, libraries, preview and recovery. |
| `workspace-sync.js` | Claims this browser's projects into the owner workspace and joins another device by pairing or recovery key. |
| `assets.js` / `assets.css` | The asset library across accessible projects, with the current project's budget. |
| `asset-chat.js` / `chat/chat.css` | The in-chat GLB viewer. Its JavaScript loads only when a turn returns a model. |
| `finance.js` / `finance.css` | The read-only finance review panel. |
| `sonic.js` | Quiet activity tones for live work. |
| `credits.js` | The xAI balance chip, per-mission cost and the visible Stoppa in the header. |
| `fonts/` | Self-hosted Geist and Geist Mono (SIL OFL 1.1, see `fonts/OFL.txt`). |

`mission-replay.js` stays in the tree for tests and is not loaded by the Studio shell. `asset-studio/` is the retired standalone prototype and is not a runtime entrypoint.

## Layout

- **Header** — a hairline bar with menu toggle, a new chat shortcut, the current project and chat name, the Studio button and the one global state pill. Idle `Redo` stays in the status node for assistive tech and reload checks, and is visually quiet. Working, waiting and error states remain visible. On phones the same project and chat name sit in a compact floating identity between the chrome controls, and hide while Studio or a preview owns the screen. The active-run Stoppa action remains in the header; usage and balance live with project tools.
- **Chats & projects menu** — a temporary overlay drawer that remembers its open state. `/` focuses chat search outside editable fields. History and other projects sit above balance, Mina spel, Synka enheter and Projektverktyg. Tab stays in the open drawer or dialog. Escape dismisses the foreground surface first. Opening a conversation closes the drawer. Deleting asks "Radera för alltid?" and sends `DELETE /v1/projects/:id/missions/:missionId`, which erases the conversation on the server (messages, events, attached images, permits, its runs' journal chains, checkpoints and tool records); project files and saved games stay. A running conversation is refused.
- **Conversation** — a new chat offers a quiet identity, a short purpose line, a larger writing area, an image picker and four shortcuts that fill the draft without sending. Ctrl/Cmd+K focuses the composer. The same input becomes compact in a transcript, with the phone keyboard or on short screens. Images have a single removable preview. User turns sit in a bubble; answers, work summaries and live steps share one reading column. Copy and retry appear on hover or focus, and stay visible on touch. A finished checklist stays readable and loses its progress bar.
- **Visual HTML cards** — a complete fenced `html` response is rendered inline as a responsive preview card, with a source toggle and copy action. The preview runs in an opaque-origin sandbox: local inline interactions are allowed, while network requests, external scripts, forms, nested frames and top-level navigation are blocked by sandbox/CSP. Draft streaming shows a lightweight placeholder; the iframe is created only for the completed answer.
- **Studio** (right panel) — the header button and Ctrl/Cmd+B open the same overview: available progress, preview or files. Filer, Diff, Terminal, Förhandsvisning and the conditional Förlopp tab share the close row. On phones the close control sits in the floating chrome row, and the workspace toggle parks with the left controls so the two never cover each other. Arrow keys, Home and End skip unavailable tabs. Ctrl/Cmd+P focuses file search. The file list sits beside the source in a wide panel and above it in a narrow one. A live build board takes over the stage during a build. Reloading a chat restores redacted terminal output the owner already saw live.
- **Secondary surfaces** — Connections, Robot and Robotlabbet share the same charcoal tokens, Geist type and 48 px chrome. Camera heat colours stay local to Robot.

## Design system

`studio.css` owns the black chat tokens, shell, conversation, plan, sources, suggestions, composer and responsive layout. The inline viewer, library and finance styles consume these tokens. Connections and Robot run outside the shell; Robotlabbet also exports its stylesheet with the scenario.

- **Tokens first.** True-black surfaces (`--ink-0…4`), light system text (`--text-1…4`), one NyaNinja identity green (`--accent`) and semantic states (`--ok`, `--warn`, `--bad`). The accent is used sparingly for the bot mark, live state, focus and links; semantic colours are reserved for actual status. The conversation uses a native chat rhythm: assistant text on the canvas, user turns in dark bubbles, and owner decisions as rounded cards.
- **Each component is defined once.** Breakpoints change tokens or layout only. Workspace rules sit with the other component sections; reduced motion stays last. `test/studio-layout.test.mjs` enforces one base rule per core selector and reserves `!important` for `[hidden]` and reduced motion.
- **Layout contract.** The chat remains the main surface at a `--chat-max` reading width. The history drawer overlays it without changing its dimensions; the Studio panel remains a separate right-side workspace on wide screens and a full-screen surface on phones. Plans signal availability without forcing the workspace open.
- **Truthful UI.** Every status comes from a streamed event or the journal. Nothing on the build board is timed, estimated or simulated.

## Verification

- `npm test` — markup, script and stylesheet contracts.
- `npm run studio:browser-smoke` — Chromium at desktop, laptop, tablet, short landscape, phone and compact phone: overflow, touch targets, editable starters, menu and dialog focus, keyboard navigation and long file paths; screenshots in `artifacts/studio-layout/`.
- `npm run studio:workspace-continuity-smoke` — shared chat and device state across two local browser contexts.
- `npm run studio:chat-state-smoke`, `studio:build-board-smoke`, `studio:no-autospend-smoke`, `studio:mobile-keyboard-smoke`, `studio:chats-menu-smoke` — conversation states, the live build board, "nothing paid starts by itself", the iOS keyboard, and the chats menu (open, continue, delete, refusal while running, other projects, phone drawer).

## Boundaries

- A preview opening, a canvas capture or a finished chat turn is not proof that a game is playable; gameplay status comes from the playtester's claim ledger.
- The preview screenshot bridge runs inside project content and is diagnostic, not evidence.
- Project IDs and keys are generated in this browser. They scope access to a project; they are not user accounts.
- A static file server can show the shell, but chat, projects and previews need the Worker.

## Creative Studio

The Studio shell does not load an in-chat visual editor. The Worker still keeps the authenticated composition route at `GET/PUT /v1/projects/:id/creative-studio/composition`, and compositions remain a versioned document at `data/creative-studio/composition.json` in the project workspace. That route is a storage contract, not a visible Studio surface.


### Conversation verification

The checklist belongs to the turn and stays visible when activity groups close. The stream reuses completed Markdown blocks and updates open code blocks in place. Copy and wrap act on the current code. A final answer can replace the whole draft. Run `npm run studio:chat-state-smoke` with the default viewport and with `STUDIO_SMOKE_VIEWPORT=390x844`. The browser uses scripted responses, including split code and correction, with no paid model calls. Compare `reading.png` and `research-done.png` in `artifacts/studio-chat-state/`. Physical iOS keyboard and VoiceOver review remains a manual follow-up.
