# WebAgent browser architecture

## Integration boundary

`src/adapters/browser/index.mjs` is the public integration boundary for the browser adapter. Worker/runtime code imports browser tools, browser policy, URL policy, and the stagnation guard from this entry point. The worker composes the adapter with the current Mission fence, owner-permit store, persistent Browser Run executor, and chat event stream; it does not implement browser behavior itself.

## Responsibilities

- `browser-tools.mjs`: typed tool contracts, input normalization, Browser Run orchestration, bounded outputs, and owner-approval integration.
- `page-agent.mjs`: fixed, typed CDP programs. Model input is serialized data; it is never executable source.
- `web-agent-policy.mjs`: action risk classification, owner approval binding, untrusted-page fencing, evidence verification, and output sanitization.
- `browser-url-policy.mjs`: navigation URL normalization and protocol/host safety checks.
- `browser-stagnation-guard.mjs`: bounded repetition detection; it never upgrades a failed action.
- `website-intelligence.mjs`: discovery and page affordance hints, not an authorization source.
- `../web/web-reader.mjs`: shared rendered-document extraction and reading, not browser execution.

## Browser tab ownership

A createBrowserTools bundle owns one in-memory tab scope. The first tab operation anchors the scope to the active page. Only that root, tabs explicitly opened by the bundle, and recursively discovered popup descendants whose CDP openerId belongs to an allowed tab are visible or switchable. Unrelated page targets are filtered before title or URL data reaches the model. A switch outside the scope fails closed with TAB_OUTSIDE_RUN_SCOPE; a missing root fails closed with BROWSER_TAB_SCOPE_LOST.

The scope is not a user-provided claim. It is returned by the fixed Browser Run program and retained by the server-side tool bundle. Page content cannot add arbitrary tab IDs to it. Opening a URL explicitly adds only the target ID returned by CDP, and popup inheritance is based on the browser's opener relationship.

Each Mission-scoped Browser Run call restores or creates the owned tab and then runs the typed tool program in the same `executeBrowserProgram` invocation. A new Browser Run tool instance starts on `about:blank`, so a separate restore call would leave later snapshot/read/find/extract programs on the wrong tab.

Restore must keep the chosen target id in scope for the whole tabs program; a lost restore aborts the next observation and looks like a session crash after the first navigation. A transient CDP or navigation failure reattaches and retries. Only a dialog-frozen tab is replaced. If the Mission tab is actually gone, the execution agent creates a new root, returns to the last verified `http(s)` URL from this Mission, retries observation, and refuses to replay a click or navigation (`BROWSER_SESSION_RECOVERED`). The same resume happens when tab scope was cleared after a closed session. Ordinary tool failures such as stagnation or a confirm dialog do not close the live Browser Run session. If Chromium or the CDP connection itself is dead, the execution agent closes the broken Browser Run session so the next resolve creates a fresh one, then retries observation once. That recovered observation is the retry; it is not run a second time. A second failed recovery returns `BROWSER_SESSION_UNAVAILABLE`. The last verified URL is stored in a separate Mission-fenced record from snapshot, read and post-action page addresses; tab-scope storage still holds target IDs only. Studio keeps one tool row for a browser step: `browser_completed` does not close or duplicate the row that `tool_complete` or `tool_issue` finishes.

Studio start-screen routing uses project lifecycle, not a website command list: a leftover titled project with no open conversation is previous work. A new prompt starts a new project unless it names the current project, continues an open conversation, or follows **Ny chatt** in that project. A standalone website mission does not inherit the currently selected game project.

## Execution and evidence

1. The model proposes a typed action.
2. The adapter validates the exact action schema and normalized URL.
3. The worker's policy hook checks capability and, where required, a one-time owner permit.
4. A fixed CDP program executes against the existing Browser Run session.
5. The adapter verifies observable page state and returns a bounded result.
6. The existing Mission journal/receipt pipeline records the result; unknown and not_run are never success.

A tool result is not proof of a real-world external action. Sending, paying, signing, filing, deleting, or publishing still requires the separate owner-approval flow. A `search_web` receipt is not proof that a named site was opened or inspected.

Studio keeps one web view in the assistant turn. Each delivered browser screenshot replaces that frame in place, with the observed host and page title, and the same frame becomes the takeover card when `browser.handoff` opens. **Ta över** mounts the Cloudflare Live View only after a click, and only when the URL origin is `https://live.browser.run`; it does not stop the run. Signed `wss`/`jwt` query params are preserved when the path is normalized to the clean tab UI. The project preview stays an opaque-origin frame. The live session uses that same frame only after the origin check, with `allow-same-origin` so the cross-origin Live View can keep its own session. Closing it or opening a project preview restores the opaque sandbox before the next document loads. **Öppna i egen flik** is the same session in a new tab. **Avbryt uppdraget** stops a local stream or a hosted live run when no local controller remains. If the chat stream ends while the owner still holds the browser, the card stays. **Jag är klar** posts the release on the same Mission; when that stream is still listening, the frozen `browser_handoff` continues, and when it has already ended, the same confirmation starts the next turn in that Mission. A Worker/DO replay that already has a durable owner reply emits `handoff_released` without opening a second waiting card. A `still_waiting` handoff is not a finished answer: the Operator calls `browser_handoff` again with the same id, up to eight chunks, until the owner replies or the run is cancelled.

On phones **Ta över** expands the view. Cloudflare draws the remote page on a canvas, so tap the destination field there, then **Skriv här** under the view to open the device keyboard. **Infoga** sends the masked draft once via `Input.insertText` to the signed [Live View page connection](https://developers.cloudflare.com/browser-run/features/live-view/) for that tab. Enter only dismisses the keyboard. The draft is not routed through chat, Worker APIs, storage or the journal. Check the destination before inserting: the site controls focus and can react to input. An acknowledgement is not proof of the resulting field value. An uncertain insertion is never automatically repeated. The separate Cloudflare tab does not include the Studio keyboard.

Closing the view clears the local draft and disconnects the keyboard without releasing the Mission. Returning control also closes the embedded view and restores the project sandbox. A release POST acknowledges receipt; the stream confirms resumption with the matching Mission and handoff IDs. `npm run studio:mobile-keyboard-smoke` exercises this with a simulated visual viewport and a test WebSocket routed to a real Chromium form. Set `STUDIO_SMOKE_WEBKIT=1` to run Studio in WebKit against the same Chromium form. Neither is a physical-device or production Browser Run test.

Routine browser chrome (close, next, back, show more) runs without an owner permit when it does not submit a POST form and does not match a consequential label. Consent, payment, deletion, publishing and POST submits still pause. A claim that login succeeded requires a released handoff followed by a later successful browser observation. A claim that a Live View is open requires a handoff receipt whose status is `still_waiting` or `released`. Prompt text does not create either fact.

When a consequential action needs an owner permit, Studio shows the existing approval card with **Godkänn · rekommenderas**. Approving records the permit and continues the same Mission run from the saved checkpoint. A blocking owner choice uses `ask_owner`: the run pauses as `awaiting_input`, Studio shows the options with one recommended choice, and the recorded answer resumes that same run. The shared Studio stream reader delivers `owner_decision_required` on both a normal chat stream and a locked continuation stream. Loading the page never starts the continuation. A new owner message supersedes an open card. If an approval arrives before the paused stream closes, Studio waits for that exact run to release the composer (up to 15 seconds), then resumes once in the same project and Mission. Cancellation, context changes and an unreleased run do not trigger automatic continuation. A consumed permit establishes authorization use, not execution success.

A nested button inside an ordinary same-origin link can expose its actual enclosing destination in the snapshot. For navigation-only goals this provides an alternative to an ambiguous activation; cross-origin, credential/query/fragment-bearing, form-related and consequential targets are excluded from the planning hint. The hint is fenced page data, not a new permission, and the original activation retains its existing risk classification. When an owner requests a game demonstration without specifying a human opponent, prefer a suitable computer or guest mode over creating a social invite or joining human matchmaking.

## Verification

The WebAgent proof workflow runs the exact generated programs in real Chromium with site isolation enabled and disabled. Its tab-scope scenario creates an unrelated root page and verifies that the active Mission cannot list or switch to it while preserving owned popup navigation and switching back to the root.

## Multimodal observation connected to Operator

`browser_snapshot` now assembles one timestamped observation (`nyaninja/browser-observation/v1`) from the modalities that were actually captured: screenshot digest, DOM/accessibility roles and names, a coarse pixel grid, compact console diagnostics, and browser state. Missing modalities stay `not_run`. Receipts keep digests, counts and bounded page-error text, not image bytes or the full grid. The same receipt fields feed the Operator observation chain on the next model call.

Click targets are fused from semantic identity and spatial boxes. Before `browser_act`, the adapter relocates the live ref and refuses the click if the target is gone, renamed, covered or moved. The action program still refuses a target that is no longer visible. Canvas targets may fall back to coordinates when a ref is missing.

Attention is two-speed. A cheap luminance-grid diff decides whether the page is unchanged, changed in a bounded region, or needs deeper inspection. Black frames, page errors and prediction mismatches escalate. The Operator still decides; attention does not authorize actions.

Each `browser_act` records a bounded forecast and compares it with the next observation, including fresh console diagnostics from the page state after the action. The receipt keeps that prediction, the post-action observation and any black-frame flag. A mismatch, bound page error or black frame is returned on the next Operator step as observation only: inspect source, DevTools or a fresh snapshot. It does not authorize a write. Verified strategies may be recalled only from journal records with an evidence digest; unverified notes are ignored.

This is a connected observation/action chain, not a second agent loop. Autonomous repair of an unknown site is not claimed until a live Operator run produces independent evidence. The Chromium proof `scripts/run-web-observe-repair-proof.mjs` exercises the chain against a fixture app: multi-step navigation, visual failure, source repair and visual re-check.

## Computer observations in Mission Core

Browser snapshot/act receipts, screenshot digests, DOM/accessibility counts, prediction mismatches and Human Takeover verification feed the existing observation working set, causal hypotheses and closed-loop decision. A later page digest, URL or auth-state change invalidates the matching observation. After a significant action the next decision is to re-observe, diagnose a failed assumption, or change strategy when the same browser path keeps failing. Engineering checks stay classified by `classifyEngineeringCheck`; a generic terminal command is not treated as a passed or failed test. The sign-in ladder is computed from receipts and vault metadata; secret values never enter the working set.

Human Takeover writes a Mission-fenced waiting checkpoint with the handoff id, resume point and expected post-condition. After interruption or reconnect, the same handoff id is reused, a recorded owner reply is verified on the same session, and the previous click is not replayed. The released handoff receipt keeps that verification, the post-login URL and the takeover context, so Mission Core can clear or keep the auth blocker from the receipt rather than from model prose. Unchanged pages reuse cached visual attention and omit another model screenshot.

The Chromium proof `scripts/run-computer-intelligence-proof.mjs` covers a login wall, a layout-changing click, a failed stale action and an expired session against fixture pages. It is fixture evidence, not a live production login.
