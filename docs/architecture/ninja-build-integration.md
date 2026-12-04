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
- Explicitly report binary artifact capture, browser verification and gameplay verification as `not_run` / `not_captured`.

## What is reused from Ninja

Ninja's `src/build-filewise.mjs`, `src/build-file-waves.mjs`, `src/coding-agent-context.mjs` and `src/coding-agent-loop.mjs` establish useful practices: inspect real source context, declare a bounded file plan, respect dependency order, apply targeted changes, and use actual command/browser feedback for repair.

NyaNinja does not import these modules directly. They depend on Ninja's Operator, Cloudflare bindings, game-build pipeline and receipt model. Copying them verbatim would create a second build/repair authority. The first NyaNinja adapter translates the build boundary into NyaNinja's snapshot, ToolRegistry and isolated execution-container contracts.

## Why NinjaBuild is not the cloud build backend

`Neuralwiz/ninjabuild` is a local Windows development console. Its own architecture states that it is not Ninja's cloud Operator, not Browser Run, and not a game-test or deployment system. Its documented cloud device bridge currently reports `taskPolling:false` and `taskExecution:false`. It is useful as a source of local terminal UX and workflow ideas, but it is not the production execution engine for NyaNinja.

## Current limitations

- The adapter does not install dependencies. Missing packages must be handled as an explicit follow-up, not by silently introducing network access.
- Only npm projects with a `build` script and an explicit npm `packageManager` declaration are supported. Dependency lockfiles remain protected by the project write policy and are not used as writable workspace inputs. pnpm, yarn and bun are rejected.
- Project lifecycle scripts are untrusted code and run only inside the isolated execution container. They are not run in the Worker.
- Build output directories and binary assets are not yet captured into a content-addressed artifact store.
- A successful command is not proof of a working app or game. Browser Run, gameplay tests, visual review and independent verification remain separate gates.
- The Runner Bridge / standalone Bubblewrap runner is still a separate control-plane path and is not claimed to be provisioned by this adapter.

## Acceptance

The adapter's tests cover deterministic plan digests, fixed command allowlisting, unsupported package managers, build/test/typecheck stage order, workspace mutation detection, and preservation of unknown outcomes when workspace export is incomplete.

A release still requires the repository's complete test suite and a real project run. No production deployment or StarCraft-like game build is implied by unit tests alone.
