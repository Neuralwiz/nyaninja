# NyaNinja Studio

The Studio is the dependency-free web app served by the `nyaninja-repair-control` Worker at `nyaninja.cryptchat.chat` (Workers static assets, this folder). The shell and visual system live here. `studio.js` owns the current conversation and streaming lifecycle; `chat/chat.css` contains the conversation-specific presentation layer:

| File | Role |
| --- | --- |
| `index.html` | The shell: header, stage, conversation column and composer. |
| `studio.css` | Shared tokens, shell, conversation, composer, context and responsive layout. |
| `studio.js` | Chat streaming, turn view, build board, libraries, preview and recovery. |
| `workspace-sync.js` | Claims this browser's projects into the owner workspace and joins another device by pairing or recovery key. |
| `assets.js` / `assets.css` | The project asset library, including saved chat models. |
| `asset-chat.js` | The in-chat GLB viewer, loaded only when a turn returns a model. |
| `sonic.js` | Quiet activity tones for live work. |
| `credits.js` | The xAI balance chip, per-mission cost and the visible Stoppa in the header. |
| `fonts/` | Self-hosted Geist and Geist Mono (SIL OFL 1.1, see `fonts/OFL.txt`). |

`mission-replay.js` stays in the tree for tests and is not loaded by the Studio shell. `asset-studio/` is the retired standalone prototype and is not a runtime entrypoint.

## Layout

- **Header** — a hairline bar with menu toggle, a new chat shortcut, the current project and chat name, the Studio button and the one global state pill. Idle `Redo` stays in the status node for assistive tech and reload checks, and is visually quiet. Working, waiting and error states remain visible. The name stays visible on phones. The active-run Stoppa action remains in the header; usage and balance live with project tools.
- **Chats & projects menu** — a temporary overlay drawer at every viewport size. It starts closed, dims the background and never reserves width from the conversation. On phones the drawer uses the available width so the composer does not show through. Ny chatt, search, project history and other projects sit above Mina spel; connections, import, project memory, new project and device sync are grouped under Projektverktyg as one quiet list. Balance, Mina spel and Projektverktyg are rows in the drawer foot. Opening a conversation closes the drawer and continues it in place. Deleting asks "Radera för alltid?" and sends `DELETE /v1/projects/:id/missions/:missionId`, which erases the conversation on the server (messages, events, attached images, permits, its runs' journal chains, checkpoints and tool records); project files and saved games stay. A running conversation is refused.
- **Conversation** (centre) — the home screen for a new chat, then the transcript: text interleaved with folded work summaries, a live work line with its real steps, and the composer. User turns sit in a quiet bubble; answers stay in one reading column. Copy and retry appear on hover, and stay visible on touch. Follow-up ideas are plain lines under the newest answer. A finished checklist stays readable and loses its progress bar, so the answer keeps the room. A new chat keeps the project without a banner over the transcript. The composer shows an attached image when one is present. Project and chat names stay in the header; the conversation title node remains in the markup for restore checks and is visually quiet. The keyboard hint stays in the markup for the composer contract and is visually quiet. The start screen puts optional shortcuts below the input, aligned to the same reading width. They only fill the composer. The keyboard and active transcript hide them. When the phone keyboard opens, the composer stays on the keyboard.
- **Visual HTML cards** — a complete fenced `html` response is rendered inline as a responsive preview card, with a source toggle and copy action. The preview runs in an opaque-origin sandbox: local inline interactions are allowed, while network requests, external scripts, forms, nested frames and top-level navigation are blocked by sandbox/CSP. Draft streaming shows a lightweight placeholder; the iframe is created only for the completed answer.
- **Studio** (right panel) — Filer, Diff, Terminal and Förhandsvisning for the open project, plus the live build board while a game is being built and Förlopp (the plan and what the session used). The panel reads as an editor: tabs, file search, copy and line numbers. Reloading a chat restores redacted terminal output that the owner already saw live, including the work line in the conversation. Preview controls sit above the page so they do not cover it. Opens by itself when it has something to show and stays closed once closed; the header's Studio button toggles it. Opening Studio with no preview lands on Filer. Ctrl/Cmd+B toggles the workspace and Ctrl/Cmd+P focuses file search. On phones it covers the screen only when asked for, and the button gets a dot when there is news.
- **Secondary surfaces** — Connections, Robot and Robotlabbet share the same charcoal tokens, Geist type and 48 px chrome. Camera heat colours stay local to Robot.

## Design system

`studio.css` owns the charcoal tokens, shell, conversation, plan, sources, suggestions, composer context and responsive layout. `chat/chat.css` styles leftover live-activity pieces on the same tokens and does not restyle those conversation components. Reduced-motion handling remains last in each stylesheet.

- **Tokens first.** Cool graphite surfaces (`--ink-0…4`), restrained neutral text (`--text-1…4`), one periwinkle accent (`--accent`) and semantic states (`--ok`, `--warn`, `--bad`). The accent is used sparingly for live state, focus and links; semantic colours are reserved for actual status.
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

The Studio shell does not load an in-chat visual editor. The Worker still keeps the authenticated composition route at `GET/PUT /v1/projects/:id/creative-studio/composition`, and compositions remain a versioned document at `data/creative-studio/composition.json` in the project workspace. That route is a storage contract, not a visible Studio surface.


### Conversation verification

The checklist belongs to the turn and stays visible when activity groups close. The stream reuses completed Markdown blocks and updates open code blocks in place. Copy and wrap act on the current code. A final answer can replace the whole draft. Run `npm run studio:chat-state-smoke` with the default viewport and with `STUDIO_SMOKE_VIEWPORT=390x844`. The browser uses scripted responses, including split code and correction, with no paid model calls. Compare `reading.png` and `research-done.png` in `artifacts/studio-chat-state/`. Physical iOS keyboard and VoiceOver review remains a manual follow-up.
