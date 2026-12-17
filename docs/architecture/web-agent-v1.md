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

## Execution and evidence

1. The model proposes a typed action.
2. The adapter validates the exact action schema and normalized URL.
3. The worker's policy hook checks capability and, where required, a one-time owner permit.
4. A fixed CDP program executes against the existing Browser Run session.
5. The adapter verifies observable page state and returns a bounded result.
6. The existing Mission journal/receipt pipeline records the result; unknown and not_run are never success.

A tool result is not proof of a real-world external action. Sending, paying, signing, filing, deleting, or publishing still requires the separate owner-approval flow.

## Verification

The WebAgent proof workflow runs the exact generated programs in real Chromium with site isolation enabled and disabled. Its tab-scope scenario creates an unrelated root page and verifies that the active Mission cannot list or switch to it while preserving owned popup navigation and switching back to the root.
