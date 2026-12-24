# Ninja build-engine integration in NyaNinja

## Decision

NyaNinja reuses Ninja's build discipline, not Ninja's whole runtime or Operator. The existing NyaNinja Operator, project Durable Object, Mission, RunJournal, ToolRegistry, execution container and Browser Run remain authoritative.

The adapter is a single vertical slice through that existing system:

- Read the exact project execution snapshot from the project Durable Object.
- Compile a deterministic plan from `package.json`; require an explicit `packageManager: npm@...` declaration.
- If the manifest declares dependencies, devDependencies, optionalDependencies or peerDependencies, add a separate dependency-install stage before build. The fixed command is `npm install --no-save --package-lock=false --no-audit --no-fund`.
- Run dependency installation and every build stage inside the project's isolated Linux execution container. No global packages are installed and Worker bindings or signing secrets are not exposed to package scripts.
- Bind the runtime probe and every `project_build` command to the current Mission run fence. A missing or stale fence fails closed before the container command starts.
- Skip installation when the manifest declares no dependencies.
- Run only fixed npm entry points: `npm run build`, `npm test` and `npm run typecheck`.
- Stream the plan, each stage's start/completion, workspace integrity, artifact capture, signed preview and Browser Run outcome into the same chat turn.
- Bind the result to the workspace revision and deterministic plan digest.
- Compare the exported source workspace with the original snapshot; source mutations make the result inconclusive and stop the plan.
- Preserve command outcome and workspace-export integrity separately. Failed, unknown and inconclusive stages are never promoted to green.
- Classify common compiler, dependency, syntax, test and configuration failures while keeping uncertain failures explicitly unknown.
- Capture only runtime output under `dist/` or `build/` after all required stages pass; validate each file's size and SHA-256 before storing it under a content-addressed key in the project-scoped execution Durable Object.
- Bind the immutable artifact manifest to the exact workspace revision and plan digest; retain only the latest three manifests per project (100 files, 2 MiB per file, 8 MiB per build).
- The project execution Durable Object issues a 15-minute HMAC-signed read capability for `dist/index.html` or `build/index.html` and validates it again on every file read. The signing key never enters the public Worker API environment or model context.
- When an HTML entrypoint exists, `project_build` automatically opens that exact signed artifact in the persistent Browser Run and returns screenshot, DOM, canvas/image and page/console/resource-error observations to the same agent turn. The model can use those observations for the next edit/build iteration. The CDP `Page.navigate` command has an explicit 30-second per-command timeout so a cold artifact route is not incorrectly marked inconclusive by the default 10-second command limit. This is render inspection only; gameplay verification remains a separate gate.

## Tool contracts and authorization

Every registered tool carries an immutable version, declared capabilities, declared effects, approval policy, idempotency mode and bounded argument schema. The trusted Worker authorizer receives that exact contract before execution; it does not infer permission from a tool name. Model-visible tools are filtered by enabled capabilities when a capability set is supplied. External actions remain approval-gated, and all execution outcomes are journaled.

## Dependency-resolution boundary

Project lockfiles remain protected by the workspace write policy and are not imported as writable build inputs. Therefore the current install stage is explicitly `manifest_only`: npm resolves the versions allowed by the package manifest without reading or writing a lockfile. This makes ordinary dependency-backed projects buildable, but it is **not** a reproducible lockfile-pinned install.

The install command is fixed, project-local and bounded by the existing isolated-container timeout. Package lifecycle scripts are untrusted project code; they run only inside that container. A failed install stops the plan before build. The agent receives a bounded, redacted diagnostic so it can inspect the cause and choose a different recovery path without exposing tokens or credentials.

## What is reused from Ninja

Ninja's `src/build-filewise.mjs`, `src/build-file-waves.mjs`, `src/coding-agent-context.mjs` and `src/coding-agent-loop.mjs` establish useful practices: inspect real source context, declare a bounded file plan, respect dependency order, apply targeted changes, and use actual command/browser feedback for repair.

NyaNinja does not import these modules directly. They depend on Ninja's Operator, Cloudflare bindings, game-build pipeline and receipt model. Copying them verbatim would create a second build/repair authority. The NyaNinja adapter translates the build boundary into NyaNinja's snapshot, ToolRegistry and isolated execution-container contracts.

## Why NinjaBuild is not the cloud build backend

`Neuralwiz/ninjabuild` is a local Windows development console. Its own architecture states that it is not Ninja's cloud Operator, not Browser Run, and not a game-test or deployment system. It is useful as a source of local terminal UX and workflow ideas, but it is not the production execution engine for NyaNinja.

## Current limitations

- Only npm projects with a `build` script and an explicit npm `packageManager` declaration are supported. Dependency installation is manifest-based, not lockfile-pinned. pnpm, yarn and bun are rejected.
- The current workspace contract protects dependency lockfiles; lockfile-aware reproducible installation remains future work.
- Project lifecycle scripts are untrusted code and run only inside the isolated execution container, never in the Worker.
- The artifact store captures bounded `dist/` and `build/` runtime output; it is not yet a general asset vault and does not support arbitrary project directories.
- Artifact preview capabilities are short-lived read-only URLs. Authenticated project ownership and user-controlled sharing policy remain separate work; do not treat an unguessable project ID as authorization.
- A successful command is not proof of a working app or game. The signed artifact preview makes the exact compiled output available to Browser Run; the Operator must inspect that artifact and feed concrete DOM, screenshot and runtime diagnostics into the next repair iteration. Preview, playable launch and saved-game entrypoints resolve one unique safe `index.html` under `dist/` or `build/`, including nested paths such as `dist/client/index.html`. Ambiguous manifests fail closed. Delivery requires an inspected `browserEvidence` receipt bound to the artifact digest; a green `browserStatus` flag alone cannot certify the product. Gameplay tests and independent verification remain separate gates.
- The Runner Bridge / standalone Bubblewrap runner is still a separate control-plane path and is not claimed to be provisioned by this adapter.

## Acceptance

Unit tests cover deterministic plan digests, fixed command allowlisting, dependency-install ordering and failure behavior, unsupported package managers, build/test/typecheck stage order, workspace mutation detection, preservation of unknown outcomes when workspace export is incomplete, and validation of bounded content-addressed build output. Worker tests cover streamed stage states, signed artifact preview URLs and rejection of tampered capabilities.

The gated production smoke in `scripts/smoke-live-execution.mjs` uses a real project manifest with a declared dependency, verifies the isolated install stage, builds the project, captures the content-addressed artifact, opens that exact signed HTML in Browser Run, requires DOM/runtime evidence and screenshot bytes, and confirms workspace cleanup. A release still requires the repository's complete test suite and this real production project run. A Browser Run render is not gameplay proof. No StarCraft-like game build, gameplay verification or publication is implied by unit tests alone.
