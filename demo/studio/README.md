# NyaNinja Studio

The Studio is the dependency-free web app served by the `nyaninja-repair-control` Worker at `nyaninja.cryptchat.chat` (Workers static assets, this folder). It is four files plus fonts:

| File | Role |
| --- | --- |
| `index.html` | The shell: header, stage, conversation column and composer. |
| `studio.css` | The whole design system (v4 "Nattstudio"). |
| `studio.js` | Chat streaming, turn view, build board, libraries, preview and recovery. |
| `credits.js` | The xAI balance chip, per-mission cost and the visible Stoppa in the header. |
| `fonts/` | Self-hosted Geist and Geist Mono (SIL OFL 1.1, see `fonts/OFL.txt`). |

## Layout

- **Header** — menu toggle, the NyaNinja mark, the current project's name, xAI credits and the one global state pill.
- **Chats & projects menu** (left) — Ny chatt, search, every conversation of this project newest first, the other projects in this browser with their conversations, Mina spel and Nytt projekt. Opening a conversation continues it in place. Deleting asks "Radera för alltid?" and sends `DELETE /v1/projects/:id/missions/:missionId`, which erases the conversation on the server (messages, events, attached images, permits, its runs' journal chains, checkpoints and tool records); project files and saved games stay. A running conversation is refused. Docked at ≥ 1200 px (collapsible, remembered), a drawer below that.
- **Stage** (left) — the home screen, the live build board while a game is being built, or the running game in a sandboxed iframe.
- **Conversation** (right) — the transcript, each turn's live work line with its real steps folded underneath, and the composer. On phones it becomes a bottom sheet that collapses to the composer.

## Design system

`studio.css` is ordered: fonts & tokens → base → shell & header → stage & home → conversation → work trace → evidence cards → composer → libraries & menu → preview & toast → responsive → motion preferences (always last).

- **Tokens first.** Midnight surfaces (`--ink-0…4`), text (`--text-1…4`, all WCAG AA on `--ink-2`), one accent (`--accent`, lantern gold) and semantic states (`--ok`, `--warn`, `--bad`). Components reference tokens, never raw colours. The accent marks the brand, live state and links; state colours are never decoration.
- **Each component is defined once.** Breakpoints change tokens or layout only. `test/studio-layout.test.mjs` enforces one base rule per core selector and reserves `!important` for `[hidden]`, the collapsed mobile sheet and reduced motion.
- **Layout contract.** `--studio-header-height` and `--operator-panel-width` drive the stage/conversation split.
- **Truthful UI.** Every status comes from a streamed event or the journal. Nothing on the build board is timed, estimated or simulated.

## Verification

- `npm test` — markup, script and stylesheet contracts.
- `npm run studio:browser-smoke` — real Chromium at desktop, laptop, tablet, short landscape, phone and compact phone: no overflow, touch targets, menu and sheet interactions; screenshots in `artifacts/studio-layout/`.
- `npm run studio:chat-state-smoke`, `studio:build-board-smoke`, `studio:no-autospend-smoke`, `studio:mobile-keyboard-smoke`, `studio:chats-menu-smoke` — conversation states, the live build board, "nothing paid starts by itself", the iOS keyboard, and the chats menu (open, continue, delete, refusal while running, other projects, phone drawer).

## Boundaries

- A preview opening, a canvas capture or a finished chat turn is not proof that a game is playable; gameplay status comes from the playtester's claim ledger.
- The preview screenshot bridge runs inside project content and is diagnostic, not evidence.
- Project IDs and keys are generated in this browser. They scope access to a project; they are not user accounts.
- A static file server can show the shell, but chat, projects and previews need the Worker.
