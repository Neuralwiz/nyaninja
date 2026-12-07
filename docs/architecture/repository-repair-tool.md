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

That limitation is deliberate: a URL is not authorization. The project-scoped encrypted connection vault is only a credential-storage primitive; the GitHub App installation flow, verified account principal, repository grants, token broker, immutable repository import and reviewed commit export are not yet active. Do not pass a personal token to the model or Linux container to work around this gap.

The intended extension is a provider-backed repository workspace attached to the same Operator/Mission. It will pin an upstream commit, fetch through the server-side GitHub adapter, materialize a bounded source snapshot in the existing Linux execution environment, and reuse the existing RepairAgent, offline evaluator, Browser Run, journal and owner approval. After approval, the provider adapter—not the candidate container—will create the reviewed Git commit. See `external-repository-workspaces.md` and `repair-sandbox.md`.

## Claim boundary

The web agent can invoke `repository_repair` after a concrete build/test failure in the active workspace, or report that evidence prerequisites are missing. It must not claim to have scanned every possible bug. The current evaluator is bounded to its trusted evaluator contract and supported source/test surface. External repository repair is not available until the provider-backed import and export path is implemented and independently verified.
