# Product decision: NyaNinja Project Rescue

**Status:** product direction accepted; implementation is not yet launch-ready  
**Primary customer:** independent developers and small software teams with an existing GitHub repository  
**Commercial objective:** earn the first repeatable revenue from a narrow, demonstrable engineering outcome before expanding the platform

## The product promise

> Give NyaNinja a real project and a concrete goal. It investigates the project, identifies problems it can substantiate, reproduces what it can, proposes or applies a bounded repair with permission, and shows exactly what changed and what the evidence proves.

The product is not "an AI that writes code". Its differentiator is a traceable engineering outcome:

- a finding is tied to source evidence;
- a bug is called reproduced only when a repeatable check demonstrates it;
- a repair is tied to an exact source revision and patch;
- tests are identified by the command actually run and its observed outcome;
- a successful build is not presented as proof of correct runtime behaviour;
- independent verification is separate from the agent that made the change;
- anything not run, not observed, ambiguous or blocked remains visibly unverified.

The customer buys reduced engineering uncertainty and useful changes, not model activity or token volume.

## Initial offer: a narrow Project Rescue

Start with repositories that can be inspected safely and have a discoverable, executable test/build workflow. Expand framework and language coverage from observed customer demand, not from a hard-coded marketing list.

### First paid deliverable

A Project Rescue report containing:

1. Repository identity, branch and exact source commit inspected.
2. Scope and limitations of the inspection.
3. Prioritized findings with file/line evidence and impact rationale.
4. Reproduction steps and results where reproduction was possible.
5. Repair proposals, each tied to the finding it addresses.
6. Exact patch/change identity for any approved repair.
7. Commands actually executed, exit status, duration and bounded logs.
8. Separate build, test, runtime/browser and independent-verification statuses.
9. Remaining risks, untested areas and recommended next action.

A report must never manufacture counts, severity, saved time, test coverage or "bugs fixed" metrics. A finding without adequate evidence is labelled a hypothesis, not a confirmed defect.

### Customer journey

1. **Connect:** customer authorizes the official GitHub App and selects one repository. No personal access token is pasted into chat.
2. **Scope:** customer chooses read-only audit or explicitly requests repair. NyaNinja states the source revision and proposed scope before consequential work.
3. **Inspect:** NyaNinja discovers project structure, language/toolchain, package/build/test entry points and repository-specific instructions. Unsupported or ambiguous environments are reported, not guessed into a green result.
4. **Diagnose:** findings are ranked by evidence strength, impact and repairability. The agent distinguishes observed facts from hypotheses.
5. **Reproduce:** run the smallest safe, relevant check in an isolated environment. Preserve the baseline result.
6. **Repair:** only after explicit authorization, create a candidate from the immutable source snapshot. Never write directly to the customer's default branch in the initial offer.
7. **Verify:** rerun the baseline and relevant regression checks against the candidate. Use a separate verifier for acceptance; browser/runtime evidence is required when the claim depends on runtime behaviour.
8. **Deliver:** present a concise report and a reviewable patch/branch. The customer chooses whether to merge.
9. **Return:** offer scheduled re-checks or a follow-up repair engagement only after the first result has delivered value.

## Release stages

### Stage 0 — prove the offer manually (no feature claims)

Use a small number of explicitly assisted pilot engagements. The operator may perform steps manually where the product does not yet automate them, but the report must distinguish manual work from NyaNinja execution. Do not accept sensitive or production-critical repositories without an agreed data-handling and rollback process.

### Stage 1 — read-only GitHub audit (first self-serve milestone)

Required before calling the audit self-serve:

- Official GitHub App installation and OAuth/callback configuration.
- Repository selection with least-privilege permissions.
- Verified installation identity and repository access test.
- Immutable source snapshot bound to repository, branch and commit SHA.
- Secret-aware handling: do not send credentials or secret values to the model or include them in reports/logs.
- Project discovery and supported inspection commands with time/output/resource limits.
- Evidence-backed findings and a downloadable, owner-controlled report.
- Clear unsupported-project and partial-inspection outcomes.
- User-visible data retention, deletion and access boundaries.

The current Studio connections page explicitly says platform connections are waiting for activation. This stage is therefore a real launch blocker, not a UI polish task.

### Stage 2 — approved candidate repair

Required before selling autonomous repair:

- Candidate workspace materialized from the pinned source snapshot.
- Write access constrained by trusted server-side policy; never trust model-supplied arbitrary write roots.
- Candidate patch and artifact manifests content-addressed and persisted.
- No direct push to the customer's default branch.
- Build/test commands selected from repository evidence and policy, then executed in isolation.
- Baseline and candidate outcomes compared without changing acceptance criteria to make a patch pass.
- Independent verifier evaluates the candidate and cannot rely solely on the repair agent's self-report.
- Cancellation, timeout, output overflow, lease loss and partial execution remain unknown or require reconciliation where appropriate.
- Reviewable patch/branch and rollback path.

The existing Runner Fabric currently executes a pinned evaluator over a read-only snapshot and is not provisioned as a persistent production runner. It does not yet provide the complete candidate-patch/artifact/independent-verification path. Do not describe it as production autonomous repair.

### Stage 3 — recurring project care

Only after Stage 1 and Stage 2 are reliable:

- Re-scan on a customer-selected schedule or repository event.
- Compare findings across pinned revisions and deduplicate recurring issues.
- Notify only on material, evidence-backed changes.
- Keep each run independently traceable and cost-bounded.
- Provide an easy pause, disconnect and data-deletion path.

## Product boundaries and architecture

Keep one Operator and one authoritative execution/evidence lifecycle.

- **Operator:** interprets the customer's goal, chooses capabilities and coordinates work.
- **Mission:** owns the task identity, approvals, state and durable event history.
- **Project Intelligence:** discovers repository structure, source relationships, project instructions and executable contracts.
- **GitHub source provider:** owns installation identity, repository selection and immutable source capture.
- **Runner Bridge:** dispatches bounded work against the pinned snapshot; no second scheduler or job database.
- **Candidate/build adapters:** create and evaluate a candidate in the existing isolated execution boundary.
- **Browser Run / Reality:** observes the actual candidate runtime where relevant.
- **Verifier:** independently checks the claim and evidence.
- **RunJournal / Mission stream:** retain bounded, hash-linked references and lifecycle transitions. Large source trees, patches and logs remain in their authoritative artifact store, referenced by digest.

Architecture Intelligence should be a derived capability over source, contracts, runtime traces and receipts. It must not become a parallel agent, mutable duplicate repository map or second evidence registry.

## Trust language

Use these labels consistently in the UI and report:

- **Discovered:** found in source or repository metadata.
- **Hypothesis:** plausible explanation that has not been reproduced.
- **Reproduced:** a repeatable check demonstrated the failure on the pinned revision.
- **Changed:** a patch was created and its digest recorded.
- **Build passed:** the declared build command completed successfully.
- **Tests passed:** the named tests completed successfully.
- **Runtime observed:** the exact candidate was opened and relevant runtime evidence captured.
- **Independently verified:** a separate verifier checked the stated acceptance condition.
- **Unknown / not run / blocked:** never translated into success.

Never collapse these into one generic green "fixed" status.

## Pricing experiments (hypotheses, not validated market prices)

Test simple fixed-scope offers with early customers:

- **Project Audit:** SEK 1,500–2,500 for a bounded, evidence-backed assessment.
- **Project Rescue:** SEK 3,500–6,000 for an agreed scope of reproducible issues, approved patches and verification.
- **Project Care:** SEK 1,500–3,000/month for a bounded recurring review after the service is operational.

Quote scope and limits before work. Track actual compute/model costs per engagement. Do not promise unlimited scans, arbitrary framework support or guaranteed bug elimination. Adjust pricing only after paid pilot feedback and delivery-cost data.

## Distribution: make the result worth sharing

The shareable object is the Project Rescue report, not a generic AI transcript.

- Private by default; customer explicitly chooses whether to publish or share.
- Public reports must be redacted and reviewed for secrets, proprietary source, personal data and internal infrastructure details.
- Every public claim links to evidence the customer has authorized to disclose.
- Show a compact before/after story: source revision, reproduced issue, change identity and verification outcome.
- Do not publish customer repository names, patches or findings automatically.
- A public demo must use a clearly labelled fixture or repository whose owner has granted permission.

The product should create word of mouth through a surprising, trustworthy result. "Self-selling" is a distribution goal, not an assumption that marketing or customer discovery will be unnecessary.

## Launch acceptance gates

Do not call Project Rescue generally available until all are true:

- [ ] A new user can authorize GitHub and select exactly one repository without pasting a token.
- [ ] NyaNinja can identify and pin the exact repository revision it inspected.
- [ ] A read-only audit completes on at least three representative external repositories, including an unsupported/ambiguous case that fails honestly.
- [ ] At least one real defect is reproduced with a repeatable check and independently reviewed.
- [ ] An approved candidate repair is applied without writing to the default branch.
- [ ] Baseline and candidate checks run in an isolated environment with receipts and bounded logs.
- [ ] An independent verifier can reject a deliberately bad candidate.
- [ ] The report distinguishes all evidence states and contains no unsupported success claims.
- [ ] Disconnect, authorization revocation and customer data deletion are tested.
- [ ] A customer can understand the report without reading raw logs.
- [ ] At least two external pilot customers complete the workflow; at least one pays, and delivery cost and time are measured.

## First execution priority

The highest-leverage next engineering slice is not another architecture abstraction. It is the first vertical path:

**GitHub App authorization → repository selection → immutable source snapshot → read-only Project Intelligence audit → evidence-backed report.**

This produces a useful, lower-risk paid deliverable before candidate repair is complete. Then extend the same Mission and source snapshot into approved candidate repair, build, Browser Run and independent verification.

The release should be measured by an external user completing that path, not by module count, lines of code or internal demo status.
