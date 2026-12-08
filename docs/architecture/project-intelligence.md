# Evidence-driven project intelligence

NyaNinja must not assume that an unfamiliar repository uses a particular language, framework, package manager, directory layout, or build command. The Operator owns the reasoning; project intelligence supplies a deterministic, content-bound map of what the repository actually declares.

## Contract

`inspectProjectIntelligence` is a read-only discovery operation over the current workspace inventory. It:

- binds the result to a SHA-256 digest of every accepted path, size, and content digest;
- reads only bounded, non-sensitive metadata files and verifies every read against the inventory digest;
- discovers structured manifests, dependency declarations, lockfile identities, declared package managers and runtime engine requirements, task targets, CI commands, documentation commands, and file-extension distribution;
- reports the exact source path and discovery confidence for every command;
- returns `unknown`, `partial`, or `incomplete` instead of inventing a profile when evidence is absent, truncated, or inconsistent;
- never executes discovered commands and never treats their presence as authorization.

Metadata reads are paginated because the existing workspace read contract is bounded per request. A profile is deterministic for the same ordered content inventory; input ordering does not affect its digest.

## Operator integration

The shared `inspectProjectIntelligence` profile is the single source of truth for repository manifests, dependencies, lockfiles, runtime requirements, CI/task command candidates, integrity evidence, and `profileDigest`. `workspace_analyze_project` exposes that profile directly for general software work. `game_inspect_project` composes the same profile with its bounded game-specific source map, line-level `sourceEvidence`, declared `availableProjectCommands`, asset inventory, and optional slot-domain observations. It does not create a second intelligence engine or project registry.

For game work, the Operator should call `game_inspect_project` once as the initial project map, then read the exact relevant files and trace callers/tests with `workspace_search`. It should not call `workspace_analyze_project` redundantly unless the game inspector is unavailable or the task concerns the wider repository. For other software work, use `workspace_analyze_project` as the entry point. In both paths, command candidates remain untrusted data and tool selection must follow declared capabilities, risk/effects, project evidence, and authorization.

`sourceEvidence` snippets and subsystem signals are navigation aids, not proof that a feature is complete or absent. `availableProjectCommands` are declarations, not executed checks. Source, build, runtime, browser, and gameplay evidence remain separate; `unknown` and `not_run` are never promoted to pass.

## Open-world behavior

This is not a closed list of supported stacks. Known structured formats are parsed as evidence sources, while all other project files remain visible through the inventory and extension profile for deeper Operator inspection. Dependency names are reported as observed data rather than mapped through a hard-coded framework catalog. New manifest readers can be added as parsers without changing the Operator, repair loop, or execution policy.

Unknown formats remain unknown. The agent may inspect additional files, CI, repository history, and runtime behavior before proposing a strategy. It must not infer that a command exists merely because a language or framework is suspected.

## Execution boundary

Every discovered command is untrusted repository data. Before execution, the Operator must:

1. identify the command's exact source and applicable working directory;
2. inspect the command and relevant scripts it invokes;
3. resolve required dependencies and whether network access is necessary;
4. select a sandbox/runtime whose isolation properties are independently probed;
5. run baseline commands before edits and bind results to the source snapshot and runtime identity;
6. keep secrets and privileged credentials outside the candidate process;
7. record exit status, timeout, output digest, environment identity, and whether the result is complete.

A command declaration is not proof that the command works. A green exit code alone is not proof that a repair is correct. Missing evidence remains `not_run`.

## Current boundary and next architectural work

This vertical slice is integrated as the `workspace_analyze_project` Operator tool for general software tasks and is reused by `game_inspect_project` for game tasks. Both operate on the existing user-project workspace and share one intelligence implementation; no second project registry or mission engine is introduced.

It does **not** yet turn the current NyaNinja project workspace into a general Git hosting integration. The current Durable Object workspace still has bounded file/blob/snapshot quotas, and the repair sandbox still has fixed staging and candidate execution paths. General repository support therefore requires a content-addressed Git snapshot provider, object-storage-backed source artifacts, dynamic runtime/adapter conformance, and isolated baseline execution before broad claims of arbitrary-repository repair are justified.

The build planner currently executes only the npm adapter and dependency-free standalone HTML path. Before an npm build, the existing isolated execution container is probed with a fixed, non-project-controlled tool list (`node`, `npm`, `python3`, and `git`). The resulting version profile is content-digested and included in the build plan; the declared `packageManager` npm version must match the installed npm version exactly. A missing, malformed, or mismatched runtime profile blocks the build instead of silently running against an assumed image. This is runtime evidence, not yet a multi-language adapter registry. npm projects with a valid `package-lock.json` use `npm ci`; projects without a lockfile may use manifest-based `npm install`, but the plan explicitly records that it is not lockfile-reproducible. Conflicting package-manager lockfiles are rejected rather than silently selecting one. The runner must verify source hashes before the first command and preserve separate command, workspace-integrity, artifact, browser, and gameplay outcomes.

The next steps should replace storage and runtime assumptions behind existing interfaces, not increase limits blindly or create a parallel workspace system. Additional package managers and language adapters must be added only with a tested runtime image/toolchain, deterministic dependency resolution, isolated execution, artifact export, and conformance tests; Project Intelligence detecting a language is not sufficient.
