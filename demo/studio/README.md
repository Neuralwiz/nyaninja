# NyaNinja Studio

The dependency-free Studio shell is served from `demo/studio/index.html`, with its visual system and application logic in separately cached `demo/studio/studio.css` and `demo/studio/studio.js` assets. The primary workspace has one clear composition: the game canvas and the Operator conversation. Project libraries and mission history are available from the project menu.

## Design system (v3)

`studio.css` is one token-driven stylesheet, ordered: tokens → base → shell layout → home scene → conversation → live work trace → evidence cards → composer → libraries & menu → preview/toast → responsive → motion preferences.

- **Tokens first.** Surfaces (`--ink-0…4`), text (`--text-1…4`), one accent (`--copper`), semantic states (`--ok`, `--warn`, `--bad`), radii, type and motion live in `:root`. Components reference tokens, never raw colours. All text tokens meet WCAG AA (≥ 4.5:1) on every surface.
- **Each component is defined once.** Breakpoints change tokens or layout only. `test/studio-layout.test.mjs` enforces this: core selectors may have exactly one base rule outside media queries, and `!important` is reserved for `[hidden]`, the collapsed mobile drawer and reduced motion. Do not add override passes at the end of the file; edit the component's own rule.
- **Layout contract.** `--studio-header-height` and `--operator-panel-width` drive the canvas/Operator split. The game canvas starts below the header at every size; on phones the Operator is a bottom sheet that collapses to the composer.
- **Hierarchy.** The header pill is the single global live state; the transcript is unboxed; the work trace is a timeline; evidence (receipts, approvals, browser hand-off, screenshots) uses shared card styles.
- Layout and interaction are verified in a real browser by `npm run studio:browser-smoke` at desktop, laptop, tablet, short landscape, phone and compact-phone sizes.

## Connected behavior

- Chat submits to `POST /api/chat` and streams model output and status events.
- The browser can attach a compressed screenshot by pasting from the clipboard or dragging and dropping an image onto the chat composer. There is intentionally no dedicated screenshot button.
- With durable Worker configuration, chat can inspect and mutate the current project workspace through hash-checked file tools.
- A saved `index.html` can be loaded in the sandboxed preview iframe; local text assets resolve from the same project workspace.
- Canvas screenshots and preview runtime exceptions can trigger one bounded visual-review turn.
- Chat stream events carry sequence numbers. The client rejects gaps and lets the existing bounded reconciliation path inspect the saved workspace.
- The Operator is a persistent workspace column on desktop and a collapsible, safe-area-aware drawer on mobile. Tablet and short-landscape sizing give the game canvas and conversation usable space without creating a third navigation mode.
- The project menu exposes only connected actions: saved games, mission history and a new mission. Non-functional concept rooms and simulated command routing are intentionally not presented as live tools.
- Browser CI opens the real Studio shell at desktop, tablet, phone and short-landscape sizes, checks for horizontal overflow and verifies the mobile menu/chat interactions; screenshots are retained as a CI artifact.

## Truth and security boundaries

- The preview screenshot bridge runs inside the project iframe. Treat its messages as diagnostics, not trusted evidence; an independent Playwright runner must capture authoritative browser evidence.
- A Canvas screenshot is not a full-page screenshot and does not prove gameplay, accessibility, performance or correctness.
- The preview is HTML execution with a restrictive CSP, not a general package/build environment. External network access is intentionally disabled.
- User turns create or continue a durable Mission; initial goals, follow-up messages and final assistant responses are persisted and replayed as model context on the next turn. The visible chat view remains in browser memory. Tool receipts, per-run lifecycle, plan/task execution and checkpoints are not yet fully projected into Mission events.
- The Runner Bridge remains a separate authenticated control-plane API; chat does not yet dispatch project builds to it.
- Project IDs are browser-generated identifiers, not user authentication. The current preview endpoints do not establish a complete private multi-user ownership boundary. Do not put secrets in project files or use this preview as a confidential workspace.
- There is no general build executor or automated Playwright/gameplay runner for arbitrary chat projects. The existing Browser Game Proof is a deterministic fixture workflow, not proof of a newly generated chat project.
- A preview opening, canvas capture or successful chat response is not proof that a game is playable. Gameplay status must come from an independent browser/gameplay verifier.

## Local use

Open `index.html` in a modern browser for the static shell and its adjacent `studio.css` and `studio.js` assets. To exercise Worker-backed chat and preview, run the Worker with its required environment and Durable Object bindings and serve the Studio through the Worker asset route. A static file server alone cannot provide `/api/chat` or the project API.

The CI Worker dry-run validates bundling and the static asset manifest. It is not a deployment. Do not attach the production custom domain or claim production readiness until secrets, project ownership, Worker deployment, runner execution and independent verification have been tested end to end.
