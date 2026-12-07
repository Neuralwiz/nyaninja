# NyaNinja Project Rescue — flagship capability

**Status:** strategic application and research demonstrator; not a commitment to sell NyaNinja as a SaaS product.  
**Purpose:** make the autonomous engineering capability concrete on real repositories and create a credible path to external evaluation and collaboration.

## The capability

> Give NyaNinja a real project and a concrete goal. It investigates the project, identifies problems it can substantiate, reproduces what it can, proposes or applies a bounded repair with permission, and shows exactly what changed and what the evidence proves.

The value is reduced engineering uncertainty and demonstrated improvement—not model activity or token volume.

A finding is tied to source evidence; a bug is called reproduced only after a repeatable check; a repair is tied to an exact source revision and patch; commands and outcomes are recorded; build success is not runtime correctness; independent verification is separate from the repair agent; and unknown/not-run/blocked remain explicit.

## Why this matters

Project Rescue is the first field application for the broader NyaNinja research thesis. It forces the system to connect:

- project and architecture understanding;
- immutable source capture;
- safe execution and real runtime observation;
- causal diagnosis and bounded change;
- regression checks and independent verification;
- a reviewable evidence package.

The initial proving ground is game projects, where gameplay behaviour, assets, controls, visual feedback and runtime correctness all matter. The same foundations may later support other software domains.

## Demonstration journey

1. Select a permission-compatible repository and pin its exact commit.
2. Discover project structure, toolchain, build/test entry points and project-specific instructions.
3. Form findings with source/runtime evidence; label unproven ideas as hypotheses.
4. Reproduce the baseline failure where possible.
5. Create a candidate only inside an isolated, explicitly authorized workspace.
6. Run baseline and candidate checks under the same frozen criteria.
7. Launch the exact candidate artifact and observe the relevant runtime behaviour.
8. Ask a separate verifier to assess the claim and evidence.
9. Deliver a concise report, reviewable patch and replayable evidence bundle.

The report includes repository identity and revision, scope and limitations, findings and reproduction steps, patch identity, commands and observed outcomes, separate build/test/runtime/verification statuses, remaining risks and next steps.

## Current release gates

### Gate 1 — read-only external project understanding

- Official GitHub App authorization and least-privilege repository selection.
- Verified installation identity and repository access.
- Immutable source snapshot bound to repository, branch and commit SHA.
- Secret-aware inspection and bounded commands/resources.
- Evidence-backed project map and findings.
- Clear unsupported/partial outcomes and owner-controlled retention/deletion.

The Connections page still describes platform OAuth as awaiting activation. This remains a real external integration blocker.

### Gate 2 — model-generated candidate repair

- Candidate materialized from pinned source snapshot.
- Server-enforced write scope and isolated execution.
- Candidate patch and artifact manifests content-addressed.
- No direct write to an external project's default branch.
- Baseline and candidate checks executed with receipts.
- Independent verifier can reject a deliberately bad candidate.
- Timeouts, lease loss, output overflow and ambiguous execution remain unknown or require reconciliation.

The existing Runner Fabric and repair components are not yet a complete production candidate-patch/artifact/independent-verification service. Do not claim otherwise.

### Gate 3 — exact-artifact gameplay proof

- The model itself proposes the candidate change; no fixture-specific hard-coded patch.
- Frozen Playwright evaluator remains outside candidate write scope.
- Baseline failure is reproduced.
- The exact candidate artifact is launched and exercised.
- Independent browser/runtime receipt binds to source, patch, artifact and Mission identity.
- Negative controls and regression mutants are rejected.

### Gate 4 — external generalization

- Attempt at least three unfamiliar, permission-compatible game projects across at least two runtime/build profiles.
- Record every attempt, including unsupported projects and failures.
- Complete the full repair-and-verification path on at least two before claiming repeatability.
- Use matched tasks with the same model outside NyaNinja to test whether the integrated system adds measurable value.
- Obtain review from someone who did not implement the benchmark.

The [Autonomous Game Engineering Benchmark](../experiments/autonomous-game-engineering-benchmark.md) defines detailed protocol and claim rules.

## Architecture boundaries

Keep one Operator and one authoritative execution/evidence lifecycle:

- Operator coordinates the work.
- Mission owns task identity, approvals, state and durable event history.
- Project Intelligence discovers repository structure and executable contracts.
- GitHub source provider owns installation identity, repository selection and immutable source capture.
- Runner Bridge dispatches bounded work against the pinned snapshot.
- Existing candidate/build adapters create and evaluate candidates.
- Browser Run / Reality observes the exact candidate runtime.
- Independent Verifier checks the claim.
- RunJournal / Mission stream retain bounded, hash-linked references; large source trees, patches and logs remain in their authoritative artifact store.

Do not create a second repair engine, benchmark agent, journal, project memory or scheduler.

## How this can create external opportunity

The strongest output is a permissioned technical demonstration and evidence package, not a sales transcript.

Potential collaborators include game studios, engine/tooling teams, AI and systems researchers, universities, and experienced independent engineers. Start with a bounded challenge or independent review: one project, one question, one reproducible result.

Private repositories, findings and patches stay private unless their owner explicitly authorizes disclosure. Public demonstrations use owned or permissioned fixtures. Any manual intervention is disclosed.

Project Rescue may later support paid research, engineering engagements or a product offering if that becomes useful. That is optional and must not drive the technical claims or force a SaaS-first roadmap.

## Immediate execution priority

**Model-generated Repair Agent candidate → isolated candidate → frozen browser-game evaluator → exact-artifact runtime → independent verifier → same-Mission evidence bundle.**

This is the next capability gate because it joins the strongest existing pieces into one result that another engineer can inspect.
