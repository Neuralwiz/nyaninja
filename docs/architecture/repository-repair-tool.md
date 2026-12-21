# Repository repair as a web-agent tool

## Current active-project behavior

The `repository_repair` tool is registered in the existing NyaNinja web-agent ToolRegistry. It adapts the current repair pipeline; it is not a second agent, executor, journal or repository workspace.

Invocation:

1. The web agent inspects the active project with `workspace_analyze_project` and obtains concrete failure evidence through `project_build` or an existing gameplay diagnostic path.
2. The tool selects the latest failure packet with verified workspace integrity and sandbox-boundary evidence.
3. It reads the durable execution snapshot again and requires the exact same workspace revision.
4. It invokes the existing integrated repair path: trusted evaluator, Failure Intelligence, diagnostic experiments, candidate selection, Change Capsule, Repair Episodes, existing repair journal and owner approval.
5. The selected candidate remains pending owner review. The tool never applies a patch silently.

Missing diagnostics, missing isolation evidence, stale revisions and unavailable adapters remain `not_run` or `unknown`, never successful.

## External repository scope

This tool currently targets only the active project workspace attached to the current Mission. It does not accept a GitHub URL, clone an arbitrary public/private repository or push a commit to an external repository.

That limitation is deliberate: a URL is not authorization. GitHub App OAuth, repository grants, pinned snapshots and owner-approved workspace import now exist on the same project Durable Object. `repository_repair` still operates only on the active project workspace after that import. It does not accept a GitHub URL, clone through the model, or push a commit. Do not pass a personal token to the model or Linux container to work around this gap.

The connected path is: GitHub connection → pinned snapshot → owner-approved materialization into an empty workspace → existing RepairAgent, offline evaluator, Browser Run, journal and owner approval. Reviewed Git commit export remains unimplemented. See `external-repository-workspaces.md` and `repair-sandbox.md`.

## Claim boundary

The web agent can invoke `repository_repair` after a concrete build/test failure in the active workspace, or report that evidence prerequisites are missing. It must not claim to have scanned every possible bug. The current evaluator is bounded to its trusted evaluator contract and supported source/test surface. External repository repair can start after a verified workspace import; commit export is still unavailable and must not be claimed.
