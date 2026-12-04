# Ninja build-engine integration in NyaNinja

## Decision

NyaNinja reuses Ninja's build discipline, not Ninja's whole runtime or Operator. The existing NyaNinja Operator, project Durable Object, Mission, RunJournal, ToolRegistry, execution container and Browser Run remain authoritative.

The first adapter is a deliberately narrow vertical slice:

- Read the exact project execution snapshot from the existing project Durable Object.
- Compile a deterministic plan from `package.json`; the project must explicitly declare `packageManager: npm@...` so the runner never guesses the package manager from a lockfile it cannot safely write.
- Support only npm scripts exposed through fixed commands: `npm run build`, `npm test`, and `npm run typecheck`.
- Execute each stage in the existing isolated NyaNinja Linux execution container.
- Bind the result to the workspace revision and deterministic plan digest.
- Compare the exported source workspace with the original snapshot; source mutations make the result inconclusive and stop the plan.
- Preserve build, test and typecheck outcomes separately.
- Classify common compiler, dependency, syntax, test and configuration failures while keeping uncertain failures explicitly unknown; separate command outcome from workspace-export integrity.
- Capture only runtime output under `dist/` or `build/` after all required build stages pass; validate each file's size and SHA-256 before storing it under a content-addressed key in the project-scoped execution Durable Object.\n- Bind the immutable artifact manifest to the exact workspace revision and plan digest; retain only the latest three manifests per project (100 files, 2 MiB per file, 8 MiB total per build).\n- The project execution Durable Object issues a 15-minute HMAC-signed read capability for `dist/index.html` or `build/index.html` and validates it again on every file read; the Worker serves only files listed in that manifest. The signing key never enters the public Worker API environment or the model context.\n- When an HTML entrypoint exists, `project_build` automatically opens that exact signed artifact in the persistent Browser Run and returns screenshot, DOM, canvas/image and page/console/resource-error observations to the same agent turn. The model can use those observations for the next edit/build iteration. This is render inspection only; gameplay verification remains a separate gate.

## What is reused from Ninja

Ninja's `src/build-filewise.mjs`, `src/build-file-waves.mjs`, `src/coding-agent-context.mjs` and `src/coding-agent-loop.mjs` establish useful practices: inspect real source context, declare a bounded file plan, respect dependency order, apply targeted changes, and use actual command/browser feedback for repair.

NyaNinja does not import these modules directly. They depend on Ninja's Operator, Cloudflare bindings, game-build pipeline and receipt model. Copying them verbatim would create a second build/repair authority. The first NyaNinja adapter translates the build boundary into NyaNinja's snapshot, ToolRegistry and isolated execution-container contracts.

## Why NinjaBuild is not the cloud build backend

`Neuralwiz/ninjabuild` is a local Windows development console. Its own architecture states that it is not Ninja's cloud Operator, not Browser Run, and not a game-test or deployment system. Its documented cloud device bridge currently reports `taskPolling:false` and `taskExecution:false`. It is useful as a source of local terminal UX and workflow ideas, but it is not the production execution engine for NyaNinja.

## Current limitations

- The adapter does not install dependencies. Missing packages must be handled as an explicit follow-up, not by silently introducing network access.
- Only npm projects with a `build` script and an explicit npm `packageManager` declaration are supported. Dependency lockfiles remain protected by the project write policy and are not used as writable workspace inputs. pnpm, yarn and bun are rejected.
- Project lifecycle scripts are untrusted code and run only inside the isolated execution container. They are not run in the Worker.
- The initial artifact store captures only bounded `dist/` and `build/` runtime output; it is not a general asset vault and does not yet support uploads or arbitrary directories.\n- Artifact preview capabilities are short-lived read-only URLs. Authenticated project ownership and user-controlled sharing policy remain separate work; do not treat an unguessable project ID as authorization.
- A successful command is not proof of a working app or game. The signed artifact preview makes the exact compiled output available to Browser Run; the Operator must inspect that artifact and feed concrete DOM, screenshot and runtime diagnostics into the next repair iteration. Gameplay tests and independent verification remain separate gates.
- The Runner Bridge / standalone Bubblewrap runner is still a separate control-plane path and is not claimed to be provisioned by this adapter.

## Acceptance

The adapter's tests cover deterministic plan digests, fixed command allowlisting, unsupported package managers, build/test/typecheck stage order, workspace mutation detection, preservation of unknown outcomes when workspace export is incomplete, and validation of bounded content-addressed build output. Worker tests cover signed artifact preview URLs and rejection of tampered capabilities.

A release still requires the repository's complete test suite and a real project run. No production deployment or StarCraft-like game build is implied by unit tests alone.
