# Project Singular acceptance

This procedure is prepared and was not executed against production.

1. Confirm production `/health` still reports the authorized main tag. Do not deploy this candidate without explicit authorization.
2. On an authorized non-production Mission, establish a baseline world and materialize an isolated candidate under `/opt/nyaninja-worlds/<name>`.
3. Confirm `/workspace` baseline files are unchanged after candidate repair.
4. Independently verify the candidate on the repair computer with frozen tests.
5. Independently hash the candidate tree with `laboratory_tree_inspect` and reject a false constructor digest.
6. Revoke the tool and confirm later calls fail closed.
7. Restore after container stop and confirm candidate files rematerialize while `processesPreserved` remains false.
8. Run `node scripts/run-singular-benchmark.mjs` and keep the frozen evaluator unchanged.

Live Cloudflare restore, production Mission and deploy remain `not_run` until separately authorized.
