# NyaNinja Studio

The dependency-free Studio shell is served from demo/studio/index.html. It contains the live chat transport and project preview alongside product-concept surfaces. Some room, Reality/X-Ray and diff content remains illustrative.

## Connected behavior

- Chat submits to POST /api/chat and streams model output and status events.
- The browser can attach a compressed screenshot by file picker, paste or drag-and-drop.
- With durable Worker configuration, chat can inspect and mutate the current project workspace through hash-checked file tools.
- A saved index.html can be loaded in the sandboxed preview iframe; local text assets resolve from the same project workspace.
- Canvas screenshots and preview runtime exceptions can trigger one bounded visual-review turn.
- Chat stream events carry sequence numbers. The client rejects gaps and lets the existing bounded reconciliation path inspect the saved workspace.

## Truth and security boundaries

- The preview screenshot bridge runs inside the project iframe. Treat its messages as diagnostics, not trusted evidence; an independent Playwright runner must capture authoritative browser evidence.
- A Canvas screenshot is not a full-page screenshot and does not prove gameplay, accessibility, performance or correctness.
- The preview is HTML execution with a restrictive CSP, not a general package/build environment. External network access is intentionally disabled.
- User turns create or continue a durable Mission and persist the initial goal and follow-up messages when durable configuration is active. Assistant transcript, run lifecycle, plan/task execution and tool receipts are not yet fully recorded as Mission events; the visible chat history remains in browser memory.
- The Runner Bridge remains a separate authenticated control-plane API; chat does not yet dispatch project builds to it.
- Project IDs are browser-generated identifiers, not user authentication. The current preview endpoints do not establish a complete private multi-user ownership boundary. Do not put secrets in project files or use this preview as a confidential workspace.
- There is no general build executor or automated Playwright/gameplay runner for arbitrary chat projects. The existing Browser Game Proof is a deterministic fixture workflow, not proof of a newly generated chat project.
- Room navigation, demo game visuals, illustrative diff and Reality/X-Ray values must not be interpreted as live game telemetry or verified evidence.

## Local use

Open index.html in a modern browser for the static shell. To exercise Worker-backed chat and preview, run the Worker with its required environment and Durable Object bindings and serve the Studio through the Worker asset route. A static file server alone cannot provide /api/chat or the project API.

The CI Worker dry-run validates bundling and the static asset manifest. It is not a deployment. Do not attach the production custom domain or claim production readiness until secrets, project ownership, Worker deployment, runner execution and independent verification have been tested end to end.
