# Repository repair as a web-agent tool

The repository_repair tool is registered in the existing NyaNinja web-agent ToolRegistry. It adapts the current repair pipeline; it is not a second agent, executor, journal, or repository workspace.

## Invocation

1. The web agent inspects the active project with workspace_analyze_project and obtains concrete failure evidence through project_build or an existing gameplay diagnostic path.
2. The tool selects the latest failure packet with verified workspace integrity and sandbox-boundary evidence.
3. It reads the durable execution snapshot again and requires the exact same workspace revision.
4. It invokes the existing runIntegratedRepair closure, which uses the trusted evaluator, Failure Intelligence, diagnostic experiments, candidate selection, Change Capsule, Repair Episodes, the existing repair journal, and owner approval.
5. The selected candidate remains pending owner review. The tool never applies a patch silently.

Missing diagnostics, missing isolation evidence, stale revisions, and unavailable adapters remain not_run or unknown, never successful.

## Scope and limitation

This first tool targets only the active project workspace attached to the current mission. It does not accept a GitHub URL or clone arbitrary public/private repositories. The encrypted project connection vault does not yet implement OAuth callbacks or a GitHub account principal. Direct GitHub repository selection, private-repository authorization, content-addressed Git snapshot ingestion, and import/export to a branch remain a separate integration slice.

The web agent can invoke repository_repair after a concrete build/test failure, or report that evidence prerequisites are missing. It must not claim to have scanned every possible bug: the current evaluator remains bounded to its trusted evaluator contract and supported source/test surface.
