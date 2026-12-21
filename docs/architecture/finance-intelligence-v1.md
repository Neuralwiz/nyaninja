# Finance Intelligence v1

Status: implemented read-only vertical slice. Not a bookkeeping system, tax filing path or production autonomy claim.

## Product boundary

Finance is a specialist area inside the existing NyaNinja Operator, project workspace and Studio chat. It does not add a second agent loop, journal, scheduler, project registry or memory store.

The first release can:

- import owner-supplied SIE and CSV underlag into `data/finance/`;
- run a deterministic, digest-bound review;
- show six specialist projections: redovisning, granskning, moms, lön, analys and kundkontakt;
- keep a project-local watch that re-runs the same read-only review from the existing project Durable Object alarm;
- prepare client-mail drafts without sending them.

It cannot post vouchers, pay, file VAT, approve payroll, send mail or certify accounts. Fortnox and other ledgers are not connected. The general project workspace is not a confidential accounting archive.

## Execution path

`owner files → project workspace → finance_review / GET|POST /v1/projects/{id}/finance → durable finance state → Studio Ekonomi panel`

- `src/core/finance-sie.mjs` parses bounded SIE 4 text.
- `src/core/finance-table.mjs` parses CSV/TSV with exact hundredths.
- `src/core/finance-review.mjs` produces findings, coverage, drafts and specialist status.
- `src/tools/finance-review.mjs` exposes the read tool `finance_review` beside `workspace_reconcile`.
- `src/core/durable-object-finance-store.mjs` stores watch flag, latest review and a short history on the project coordinator.
- Studio `demo/studio/finance.js` follows that durable state. Watch refresh in the open panel is observational; the alarm path is what continues when the panel is closed.

Amounts are computed from source bytes. Model prose is not a receipt. Missing, stale or unreadable sources stay unknown or blocked.

## Safety

- Review and watch are read-only with respect to bookkeeping. Importing a source writes only the owner-selected workspace file.
- Source SHA-256 must match the bytes reviewed.
- Cross-origin finance writes are rejected.
- Project owner access is required.
- Synthetic example files are labelled and fictional.
- Continuous watch never starts a paid model run.

## Maturity

Implemented and unit-tested in this repository. Live deployment, real accountant acceptance, Fortnox API access and write autonomy remain unverified.
