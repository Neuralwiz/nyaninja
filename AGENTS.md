# NyaNinja engineering rules

1. Inspect the repository and source systems before adding a capability. Decide: reuse, connect, repair, replace or create.
2. One Operator and one project truth. Capabilities do not create competing task engines, journals, project registries or memory stores.
3. Policy is executable. Never rely on prompts to enforce write scope, protected files, approval, budget, idempotency or network restrictions.
4. Freeze evaluation rules during evolution. A candidate may not modify tests, contracts, schemas, security policy or CI gates used to judge it.
5. Evidence before status. Model prose is not a receipt. Missing, stale, contradictory or unbound evidence is not_run or needs_human, never passed.
6. Separate source checks, unit tests, build, runtime, browser, visual review and deployment states.
7. Use proportionate verification; expand checks when contracts, execution, security, persistence or deployment are affected.
8. Isolate untrusted execution. Model-generated code must not execute on the host with ambient secrets or unrestricted network/filesystem access.
9. Production deployment, destructive actions, publishing, sending, purchases and irreversible operations require explicit authorization.
10. Preserve user data, journals, checkpoints and migration state unless an explicit reviewed migration says otherwise.
11. No placeholder capabilities, decorative status, duplicate engines or speculative abstractions without a working vertical slice.
12. Report exact commit SHA, checks run, checks not run, and whether CI/runtime/browser/deployment evidence exists.
