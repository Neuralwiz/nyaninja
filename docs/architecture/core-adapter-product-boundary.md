# Core–Adapter–Product Boundary

Status: **implemented contract validator + one declaration-tested prototype adapter; not a general adapter runtime or commercial SDK**  
Repository: \`Neuralwiz/nyaninja\`

## Governing rule

**Core owns truth, policy and proof. Adapters own observation and execution. Products own intent and experience.**

The same verification kernel must be usable by NyaNinja's own product-building workflows and by an unrelated external project without importing that project's domain model into Core. This is a dependency and authority boundary, not a requirement to create a new framework or plugin marketplace.

## Responsibility map

| Layer | Owns | Must not own |
|---|---|---|
| Core / Operator | Mission identity, source identity, state transitions, policy decisions, evidence provenance, verification and promotion gates | Game rules, product routes, customer UI, framework-specific assumptions |
| Adapter / Prober | Browser/runtime/repository/build/test observation, controlled execution, environment description and capability limitations | Final trust verdict, policy override, approval or self-attestation of successful behavior |
| Product | User intent, Product Twin, domain model, assets, UX, journeys, business-specific acceptance criteria | Replacing Core evidence or bypassing authorization |

Core stays in the existing owners: \`src/core\`, \`src/policy\`, \`src/verification\`, and the existing shared journal/evidence contracts. The boundary does not authorize a parallel Core package, second journal, agent runtime, job engine or pattern store.

## Adapter declaration contract v1

The versioned JSON Schema is \`schemas/adapter-contract.schema.json\`; the domain-neutral shape validator is \`src/core/adapter-contract.mjs\`.

An adapter declares:
- stable \`adapterId\` and semantic \`version\`;
- operation IDs mapped to methods that actually exist as own methods on the adapter;
- capability IDs with \`supported\`, \`best_effort\` or \`unsupported\` status;
- an explicit reason for every unsupported capability;
- bounded limitations.

Capability IDs are namespaced strings, not Core enums. Core can validate the declaration shape without understanding whether a capability means browser DOM inspection, a game snapshot, a SQL migration or an HTTP health check.

**Declaration validation is not capability verification.** The validator returns \`declaration_validated\` and \`unverified_self_declaration\`. It checks shape and method presence only. A trusted conformance harness must execute the operation against pinned fixtures and environment, challenge negative controls, and bind the result to source, adapter, evaluator and environment digests before a capability can be called verified.

No adapter-provided \`passed\`, \`trusted\`, \`authoritative\` or \`verified\` field can grant authority. The adapter reports raw observations and limitations; Core policy and independent verifiers decide what they mean.

## Authority and isolation

1. Adapter output is untrusted input. Validate size, schema, sequence, provenance and digest before policy consumes it.
2. Adapter capability declarations never grant permissions. Write/network/deployment permissions come from existing policy and executor-enforced, scoped, expiring permits.
3. An adapter may not select, edit or weaken the evaluator, holdout corpus, policy, trust roots or verifier that judges it.
4. Untrusted adapter code must not execute inside the trusted Core process with ambient secrets. Use a separate process/runner boundary with bounded input/output and explicit capabilities.
5. The Core must not import product adapters. Products select adapters through explicit composition; no implicit auto-discovery or dynamic import from project-controlled paths.
6. Each run binds adapter ID/version, adapter source digest, declared capabilities, actual conformance evidence and environment digest.
7. Unsupported and best-effort behavior remains visible. Missing runtime authority is \`inconclusive\`, never silently promoted to success.
8. Tenant scope is assigned by trusted Core composition from authenticated organization/project context; it must never be accepted from model output or a client-supplied record.
9. Pattern Engine tenant filtering is defense in depth, not the customer authorization boundary. External use still requires tenant-bound journals/storage, authenticated routing and a service layer that never exposes another tenant's raw journal.

## Two product paths, one engine

### Internal NyaNinja Studio

NyaNinja uses the same Core to create and ship its own games, apps and websites. Product-specific requirements live in Product Twin and project-owned probes/adapters. Real project runs create source-bound observations, repair episodes and independently checked receipts.

### External Reality Verification Engine

A future external package exposes the same Core contracts to other repositories and studios. Customers bring or select adapters for their stack; they do not need to adopt NyaNinja Studio or its project model. Their source, artifacts, credentials, receipts and Pattern Engine scope remain tenant/project-isolated.

Cross-customer learning is opt-in and policy-controlled. No customer source, private traces, prompts or raw artifacts become shared training/memory data by default. Only explicitly permitted, minimized and provenance-safe patterns may cross project boundaries.

The external product is a packaging and integration path, not a second verifier implementation. The internal product and external service must run the same versioned Core contracts and conformance corpus.

## Current proof boundary

The current \`createArenaAdapter()\` is a deterministic toy-world adapter. It now declares this generic contract and is validated by schema/shape tests. It is not a browser adapter, general game engine, production runtime adapter or proof that arbitrary adapters are safe. The current adapter validator is not yet a runtime registry or process isolation layer.

## Acceptance gates

- [x] Domain-neutral, versioned declaration schema and shape validator.
- [x] Operation IDs resolve only to own adapter methods; duplicate and unknown fields fail closed.
- [x] Unsupported capabilities require explicit reasons; limitations are bounded.
- [x] Tests state that declaration validation does not establish trust or capability truth.
- [x] Deterministic toy-arena smoke fixture executes all seven declared operations.
- [x] Regression test checks transitive Core/Reality imports against product-adapter and engine-runtime boundaries; the Bubblewrap candidate loader is the only explicit non-literal-import exception.
- [x] Arena adapter operation outputs are checked to ensure they cannot emit Core verdict, approval or policy fields.
- [x] Add a Core-owned capability conformance evaluator with positive, failed-assertion, exception, accessor-evidence and tamper/pin-mismatch controls.
- [x] Run the same Core conformance evaluator against the deterministic arena and a distinct HTTP-shaped test adapter; neither fixture is represented as a production adapter.
- [x] Bind adapter identity/version/source digest, run/source identity, runner, evaluator, probe-suite and environment pins plus the Core-generated conformance receipt into the signed portable Proof Protocol manifest; missing conformance is explicitly `not_run`, and attached untrusted/incomplete receipts fail closed.
- [x] The actual Bubblewrap runner exposes a Core-probed boundary check. Its receipt preserves bounded evidence for network isolation, read-only workspace enforcement, hidden host sentinel, Bubblewrap version, host platform/architecture and Node version. Read-only is accepted only on `EROFS` after making the probe directory world-writable, avoiding a false pass from ordinary file permissions.
- [ ] Configure these independent GitHub Actions repository variables before clean-machine verification can report `VERIFIED`: `NYANINJA_PROOF_TRUSTED_ADAPTER_SOURCE_SHA256`, `NYANINJA_PROOF_TRUSTED_RUNNER_SHA256`, `NYANINJA_PROOF_TRUSTED_CONFORMANCE_EVALUATOR_SHA256`, `NYANINJA_PROOF_TRUSTED_PROBE_SUITE_SHA256` and `NYANINJA_PROOF_TRUSTED_ENVIRONMENT_SHA256`.
- [ ] Add a real browser adapter and a real project build/test adapter behind the same contract.
- [ ] Demonstrate two unrelated product types using the same Core without domain imports in Core.
- [x] Pattern Engine records are tenant-scoped; legacy unscoped records hydrate only into the internal Studio scope, and cross-tenant retrieval is blocked.
- [x] Pattern promotion eligibility defaults to `private_only`; non-private promotion requires an injected Core authorizer, and `global_verified` additionally requires independent proof explicitly verified for `global` scope.
- [ ] Implement tenant-bound journal/storage and authenticated tenant assignment before external customer use; current Pattern Engine filtering is not a standalone security boundary.
- [ ] Implement a separately governed, explicitly opted-in cross-tenant pattern export path; `global_verified` is a promotion eligibility label, not automatic global distribution.
- [ ] Package the external verifier only after offline proof verification and independent replay are complete.
