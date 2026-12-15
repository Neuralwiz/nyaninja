# Adaptive Experiment Contract

## Purpose

Represent a model-proposed experiment as a bounded, Mission-bound plan that can be reviewed, journaled and handed to an existing trusted adapter. The contract is deliberately generic: the model may invent hypotheses, observations, falsifiers and step sequences for a newly discovered product. It does not invent execution capabilities.

## Trust boundary

- The committed Mission plan digest and exact run fence are supplied by trusted runtime code.
- The model-proposed contract must match that fence and plan digest.
- Every step names a capability already exposed by the trusted adapter for this Mission. A capability name is not permission by itself.
- Adapter-specific schemas, current permits, policy checks, approval gates and the existing runBrowser/Runner fence remain mandatory immediately before every side effect.
- The validator does not execute actions, grant capabilities, create permits or authorize consequential actions.
- Executable payload keys and secret-bearing field names are rejected. Passwords, cookies, tokens and credentials must never be placed in a plan or journal.
- Step count, duration and evidence-byte budgets are explicit and bounded. The adapter must enforce actual elapsed time and bytes while executing.

## Contract lifecycle

1. The model proposes a hypothesis, goal, preconditions, steps, observations and falsifiers from current Reality evidence.
2. Trusted Mission code validates the contract against the current committed plan digest, run generation and adapter capability set.
3. The validated digest is recorded in the existing Mission journal as a proposed experiment.
4. Immediately before execution, trusted code rechecks the exact Mission fence and contract digest.
5. The existing browser/game/runtime adapter validates each typed action, applies ordinary policy/approval checks, executes it and records evidence.
6. Independent verification compares the observations with the falsifiers and required evidence. Missing or ambiguous evidence remains unknown/not_run; it is never promoted to pass.

## Deliberate non-goals in this tranche

This module is a validation foundation, not a new scheduler or experiment runner. The proposal-only operation is wired into Mission Commander and records `not_run` in the existing RunJournal. It does not dispatch work, create permits or authorize side effects. Mission generation, committed plan, journal identity and trusted adapter capability allow-list are checked before the proposal is recorded.

Mission Commander now reads the current project workspace inventory and source files through the existing trusted workspace coordinator and runs both `inspectProjectIntelligence` and `inspectProductExperience`. Their digest-bound profiles are included in the Product Genome snapshot and their digests are recorded in the same journal receipt. If the coordinator does not expose the workspace inventory/read interface, the profile inputs remain explicitly absent; the code does not fabricate them. Profile digests establish content consistency, not source-owner provenance attestation.

The Product Genome now projects typed Runtime Capture Evidence Ledger observations (`runtime_capture` and `browser_reality`) from the verified Mission journal, including artifact/environment/evaluator digests and bounded references. Their `not_run` status is preserved; they increase observation visibility but never become passed evidence. This connects the existing game/runtime capture ledger to Product Genome without copying frame bytes or creating another journal. A new `browser-reality-evidence.mjs` producer contract now accepts only trusted adapter-supplied run/session/tab/step/viewport provenance, immutable artifact-store acknowledgements and a live Mission-fence assertion. It emits distinct DOM/accessibility, screenshot, network, console and application-state artifact observations, with deterministic IDs and replay checks. Artifact bytes stay in the immutable artifact store; the existing Evidence Ledger receives only digests and bounded provenance references. Every observation remains `not_run` / `observed_not_verified`. This is a tested producer boundary, not yet a live Browser Run integration. The repository currently pins `agents` 0.34.1. Current Cloudflare Agents documentation describes `hostObserver` from SDK 0.35.0, which exposes per-tab `targetId`, `scope` and a host CDP `sessionId`; `Browser.liveView()` exposes the Browser Run session ID and target IDs. The host CDP session ID is not the Browser Run session ID. The next integration step is a deliberate SDK + lockfile upgrade, then a host-side observer that binds each capture to the exact target and session. `hostObserver` is advisory and may fail to initialize, so it must never become an authorization or enforcement boundary; missing observer data must produce no Browser Reality receipt. Browser Run and game playtest also do not yet consume model-generated experiment contracts. Existing journal receipts are counted and classified, but their presence alone is not proof of runtime behavior or requirement conformance.

## Remaining integration sequence

- Add accepted/rejected/expired proposal lifecycle events with the same canonical digest and exact Mission fence.
- Add a browser adapter that maps only currently available typed browser capabilities to the contract and validates every input with the existing browser action policy.
- Adapt game playtest to accept generated experiments through the same contract while preserving the game-specific authoritative state/evaluator boundary. Keep legacy scenario probes as regression evidence, not the only way to test a new game.
- Add an independent verifier that consumes evidence references, not model summaries alone.
- Upgrade the pinned Agents SDK from 0.34.1 to a reviewed 0.35.x release with lockfile and CI verification; integrate `hostObserver` plus `Browser.liveView()` session/target metadata. Treat observer setup as best-effort telemetry only, not authorization. Resolve the active target deterministically and fail closed on ambiguity or missing observer state. Capture each evidence type from its authoritative source; do not infer identity from URL/title or accept model-supplied provenance.
- Add self-play only after isolated session identity, budget accounting, and cleanup are proven.


## Product Genome binding

The read-only `product-genome.mjs` projection composes the existing project-intelligence profile, product-experience profile, owner-grounded requirement contract and verified Mission run-journal receipts. It does not create another registry or store. Missing source/runtime inputs remain explicitly unavailable; journal integrity is verified, but a journal receipt is not automatically proof of a successful outcome.

A generated experiment may include `productGenomeDigest`. When the trusted expected fence includes that digest, the validator requires an exact match and the pre-execution fence recheck preserves it. This prevents a plan from silently drifting to a different source/product understanding between proposal and execution.

Profile digests establish content consistency only, not provenance or independent truth. Product visual quality and requirement conformance remain unasserted until runtime observations and independent verifiers provide the relevant evidence.


The Product Genome projection can append a compact `product.genome_snapshot` reference to the same RunJournal. The full projection is not duplicated into the journal; only its digest, source digests, Mission/run/plan identity and evidence counts are recorded. An experiment proposal that is bound to the genome carries that same digest in its `adaptive_experiment.proposed` receipt, forming a verifiable reference chain without introducing another store.


## Mission Commander integration

Mission Commander now exposes `proposeAdaptiveExperiment` as a proposal-only operation. It:
1. Requires the scheduler-owned Mission run fence and rechecks it against the coordinator.
2. Loads the authoritative Mission projection and verifies the committed plan digest.
3. Requires the existing run journal and owner-grounded requirement contract.
4. Builds a fresh Product Genome projection from the current journal and binds the candidate to its digest.
5. Validates all candidate capabilities against the adapter-owned allow-list configured when the bridge is constructed.
6. Rechecks the Mission fence immediately before journaling.
7. Appends the Product Genome reference and `adaptive_experiment.proposed` to the same RunJournal.

The operation never executes experiment steps, creates permits, or dispatches tools. It returns `executionStatus: not_run`. A deterministic proposal key makes replay of the same candidate under the same Mission generation idempotent. A changed Mission generation, plan, run, attempt or candidate creates a different identity or is rejected.

The normal `executeCommitted` path also records a Product Genome digest after task execution and requirement evidence processing. Its result exposes the snapshot status and digest; a failed optional projection is surfaced as `not_recorded` rather than silently being described as verified. This snapshot records what was observed at that point in the journal and does not claim requirement conformance.


## Browser Run host observation (SDK 0.35.0)

The execution agent now uses the Agents SDK `Browser.hostObserver` hook. It records a bounded, read-only per-tab telemetry projection in that Browser-owning Durable Object:

- Browser Run session ID from `tab.cdp.sessionId`, target ID, scope and host CDP session ID are kept as distinct identifiers.
- Main-frame navigation contributes only the parsed origin; query strings, paths and fragments are not persisted.
- Network failures are counted, excluding canceled requests.
- Console events are counted by bounded event type; console arguments and page content are never persisted.
- At session cleanup, the observer attempts a bounded JPEG viewport capture and viewport measurement. The screenshot is capped at 600 KB of base64, held transiently in the Browser-owning DO until the Mission owner stores it in the private R2 artifact namespace, then the transient copy is deleted. If capture fails, no screenshot evidence is emitted.
- Network and console evidence currently contains aggregate navigation/failure counts and console event-type counts only; request URLs, headers, response bodies, console arguments and page text are not persisted.
- The observer record is bound to the exact active Mission/run/attempt/generation and trusted browser-step ID supplied by the execution owner.
- Persistent screenshot evidence is limited to the exact origin of a trusted project build/preview URL. Ordinary browsing screenshots are discarded after the call and are not written to the project evidence bucket.
- Page, Network and Runtime event domains are enabled on the host observer connection; the observer does not alter page behavior or authorize actions.
- Browser execution is serialized per project Browser owner so concurrent calls cannot overwrite the active step context.
- Live View metadata now exposes the Browser Run session ID and exact target IDs for a trusted caller to correlate with observer records.

The observer remains advisory and must never be used as an authorization or enforcement boundary. The chat-run owner now performs the cross-DO handoff: it reads the exact session/target record, requires exactly one match for the active Mission/run/attempt/generation/step and the trusted project-preview origin, stores the JPEG in the private R2 Browser Reality namespace with digest metadata, and invokes the Browser Reality Evidence Producer against the same hydrated RunJournal used by Product Genome. The journal stores digests and references, not image bytes. Ambiguous tabs, missing observer metadata, absent screenshot, stale fences, or artifact-store mismatches result in no evidence receipt. Every captured screenshot remains `not_run` / `observed_not_verified`; it is not a test pass.

The SDK upgrade is pinned to 0.35.0. This repository does not currently contain a package lockfile; CI uses `npm install` against the pinned `package.json` dependency.
