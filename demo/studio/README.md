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

- **Header** — menu toggle, the NyaNinja mark, the current project's name, the Studio button, xAI credits and the one global state pill.
- **Chats & projects menu** (left) — Ny chatt, search, every conversation of this project newest first, the other projects in this browser with their conversations, Mina spel and Nytt projekt. Opening a conversation continues it in place. Deleting asks "Radera för alltid?" and sends `DELETE /v1/projects/:id/missions/:missionId`, which erases the conversation on the server (messages, events, attached images, permits, its runs' journal chains, checkpoints and tool records); project files and saved games stay. A running conversation is refused. Docked at ≥ 1200 px (collapsible, remembered), a drawer below that.
- **Conversation** (centre) — the home screen for a new chat, then the transcript: text interleaved with folded work summaries, a live work line with its real steps, and the composer. Starters fill the composer and never send.
- **Visual HTML cards** — a complete fenced `html` response is rendered inline as a responsive preview card, with a source toggle and copy action. The preview runs in an opaque-origin sandbox: local inline interactions are allowed, while network requests, external scripts, forms, nested frames and top-level navigation are blocked by sandbox/CSP. Draft streaming shows a lightweight placeholder; the iframe is created only for the completed answer.
- **Studio** (right panel) — the running game in a sandboxed iframe, the live build board while a game is being built, and Förlopp (the plan and what the session used). Opens by itself when it has something to show and stays closed once closed; the header's Studio button toggles it. On phones it covers the screen only when asked for, and the button gets a dot when there is news.

## Design system

`studio.css` is ordered: fonts & tokens → base → shell & header → stage & home → conversation → work trace → evidence cards → composer → libraries & menu → preview & toast → responsive → motion preferences (always last).

- **Tokens first.** Midnight surfaces (`--ink-0…4`), text (`--text-1…4`, all WCAG AA on `--ink-2`), one accent (`--accent`, lantern gold) and semantic states (`--ok`, `--warn`, `--bad`). Components reference tokens, never raw colours. The accent marks the brand, live state and links; state colours are never decoration.
- **Each component is defined once.** Breakpoints change tokens or layout only. `test/studio-layout.test.mjs` enforces one base rule per core selector and reserves `!important` for `[hidden]` and reduced motion.
- **Layout contract.** The chat is the main surface: it sits between `--rail-offset` (the docked chats menu) and `--studio-offset` (the Studio panel, `--studio-panel-width`) at a `--chat-max` reading width. Studio opens by itself for a game, a build or a plan and stays closed once closed; phones are chat-first and Studio covers the screen only when asked for.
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
