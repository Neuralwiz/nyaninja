# Evidence-Grounded Intelligence v1

Status: implemented on the existing Operator, GitHub inspect tools, Mission Replay, answer policy, Adaptive Resource Intelligence and intelligence pulse. Not a second agent runtime.

## Why

A live delegated diagnosis treated `GET /health` and `health` as file paths, loaded the full catalog because the owner asked for a proposed patch, then reported a root cause after `GITHUB_RATE_LIMITED`. Replay left `goalDigest` null because the snapshot composed outcome verification without the Mission goal.

## Contract

- `classifyInvestigationTarget` distinguishes URL, HTTP route, file path, symbol and function.
- `github_inspect_public_source` and `github_inspect_source` rewrite a non-file locator to a content query. A missing file is retried once as a query. The rewrite is general; it is not a `/health` special case.
- A failed, empty or contradicted source call sets `sourceRead: false`. That receipt is not evidence that the file was read.
- If an authorized alternative read is still available and the failure is not a rate limit without identity, the finish guard asks for that alternative once. Otherwise the result stays incomplete.
- Answer policy rejects a root-cause or handler claim that is not backed by a successful source read, unless the answer admits the gap.
- Replay binds `goalDigest` and `executionStatus` from the Mission goal and last completed run.
- Read-only diagnosis stays on the inspect catalog when `patch` or `fix` only describe a proposed result. Actual repair still loads the engineering catalog.
- A verified unread-source failure can add the `source-evidence` Research Frontier question. The pulse remains model-free and review-only.

## Trust boundary

- Target classification and knowledge state grant no permission and do not raise a budget.
- Independent outcome verification remains digest-bound. A completed diagnosis is not a passed goal.
- Production still runs the previously deployed Worker until this change is released through the guarded path.
