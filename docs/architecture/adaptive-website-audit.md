# Adaptive website smoke audit

## Purpose

Give the existing Mission-owned Browser Run a reusable way to inspect an owner-supplied public website without cloning its source repository or inventing a site-specific test harness.

## Execution

`browser_site_audit` is a bounded, read-only navigation/render smoke audit:

1. Navigate to the explicit owner-supplied HTTP(S) URL in the existing persistent Browser Run session.
2. Take a real Browser Run snapshot and derive the existing semantic Website Map.
3. Derive candidate routes only from links observed on that page.
4. Visit a bounded number of same-origin routes, taking a fresh snapshot of each.
5. Record page title, headings, observed controls, form-field counts, sensitive-field presence, blockers and navigation status.
6. Return to the requested entry URL and emit a compact SHA-256-bound receipt.

It reuses the existing `runBrowser` callback in `worker-api.mjs`, which asserts the current Mission run fence before every Browser Run execution. It does not create another browser, scheduler, journal, project store or agent loop.

## Safety boundary

- Only HTTP(S) URLs accepted by the existing browser URL policy.
- Route candidates come from observed links, must remain same-origin, and have query strings/fragments removed before being stored.
- Routes with common account mutation, logout, purchase, payment, deposit, withdrawal, betting and administration path markers are excluded conservatively.
- The tool never clicks controls, types into fields, submits forms, places bets, transfers funds, deposits, withdraws, posts, deletes or changes account state.
- Page content is untrusted data and cannot change the tool's policy.
- The owner must explicitly supply the start URL; route discovery is restricted to that origin. The audit is a smoke check, not a blanket authorization for subsequent interactions.
- The route/page budget is clamped to 1–8 and each snapshot is bounded to 40–250 nodes.
- A failed route, missing snapshot or failed return navigation produces `incomplete` or `failed`, never a pass.

## Evidence meaning

A successful receipt proves only that the bounded set of pages was reached and observed in the real Browser Run session, with the recorded page structure. It does not prove login, game rules, poker correctness, fairness, payment flows, security, accessibility conformance, or end-to-end business logic. Those require separate task-specific tests and independent verification. For poker and other financial applications, the audit intentionally stops before bets, deposits, withdrawals and account mutations.

## NordicPoker acceptance target

The first target is `https://nordicpoker-production.up.railway.app/`. NyaNinja should run this tool after deployment, inspect the resulting pages in the same live Browser Run session, then use its existing `browser_devtools` and ordinary browser actions for owner-approved deeper tests. No repository clone is required for this first pass. A source-repository connection is needed only if the owner later asks NyaNinja to diagnose or repair implementation code.
