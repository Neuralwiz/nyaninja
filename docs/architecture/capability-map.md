# Cross-repository capability map

This map separates **useful design knowledge** from **verified integration**. A concept existing in a source repository does not mean NyaNinja has inherited or connected it.

## Source systems

| System | Role in the design | Reuse policy |
|---|---|---|
| NyaNinja | Clean target and canonical architecture | Implement here; no legacy dependency by default |
| Ninja | Most complete current product/Operator and proof reference | Port proven contracts and lessons; keep production reference intact |
| Serpent | Agent loop, browser observation, policy and operational controls | Reuse patterns where they fit the single Operator |
| Serpent Omega | Isolated candidate/worktree experiments, mutation and strategy learning | Rebuild with real sandbox isolation; worktrees alone are insufficient |
| NinjaBuild | Build orchestration, checkpoints, continuity and candidate experimentation | Port useful algorithms after semantic/security review; do not add another job engine |
| Aether Guard | Fail-closed policy, budgets, cooldowns and kill-switch ideas | Integrate as executor-enforced capabilities, not advisory-only policy |
| Planka | Product inventory, quality/eval methods and visual inspection methodology | Learn from methods and UX; do not copy product-specific structures |

## Capability inventory

| Capability | Best existing reference | NyaNinja today | Target decision |
|---|---|---|---|
| One authoritative Operator | Ninja Operator + NyaNinja loop | Partial loop + pure mission reducer | NyaNinja Operator owns mission/project lifecycle |
| Provider-neutral model/tool loop | NyaNinja src/core/agent-loop.mjs | Partial | Keep the small core; add adapters and protocol validation |
| Core–Adapter–Product boundary | NyaNinja src/core/adapter-contract.mjs + schemas/adapter-contract.schema.json | Partial; declaration validation and toy-arena test only | Keep Core domain-neutral; require independent adapter conformance before trust |
| Typed tool registry | NyaNinja src/core/tool-registry.mjs | Partial; schema not enforced | JSON Schema validation at executor boundary |
| Durable journal | Ninja DO/SQLite journal; NyaNinja src/core/journal.mjs | In-memory only | One durable event/evidence stream with atomic sequence |
| Source-bound repair proof | Ninja src/repair-proof.mjs | Not implemented | Port the proof contract, generalize beyond repair |
| Fail-closed proof governor | Ninja src/repair-governor.mjs | Not implemented | Preserve explicit unknown/not_run and hard gates |
| Build integrity | Ninja src/build-integrity.mjs; NyaNinja src/integrity/ | Partial local tree manifest | Content-addressed build graph and provenance |
| Browser reality | Ninja Browser Run; Serpent CDP + Shadow Loop | Not connected | Shared browser observation schema and adapter |
| Parallel research | Ninja SubNinja/source-bound search | Not connected | Research capability under same mission context |
| Image understanding | Ninja image analysis/research flows | Not connected | Visual input/reference evidence attached to ProductTwin |
| Durable candidate sandbox | Ninja sandbox DO/Container; Omega worktrees | Not connected | Real process/filesystem/network isolation; no host trust |
| Competing repair hypotheses | Omega repair strategies; Ninja repair flow | Not implemented | Experiment objects with explicit falsifiable hypotheses |
| Mutation/adversarial verification | Omega mutation/red-team concepts | Not implemented | Independent holdout, mutation and adversarial test stages |
| Candidate scoring | Omega candidate comparison | Not implemented | Hard gates + Pareto comparison; explainable evidence |
| Strategy memory / GeneBank | Omega and NinjaBuild GeneBank | Not implemented | Context-bound, evidence-backed MemoryRecord |
| Guard and kill switch | Aether Guard | Not connected | Atomic one-time capability permits enforced by executor |
| Checkpoint and continuity | NinjaBuild | Not implemented | Durable mission checkpoints in Operator, not separate engine |
| Product inventory and quality eval | Planka | Not implemented | ProductTwin, golden journeys and visual eval contracts |
| Product experience engineering | Existing Operator + Mission Core + Browser Run | Partial: source-level product discovery, compiled-artifact viewport observations and semantic hints | Keep design reasoning, visual review, implementation and repair in the same mission; add generic product-asset binding and journey evidence |
| Product asset pipeline | Existing NyaNinja R2 project asset store + Asset Studio generation | Partial: explicit game/product scopes, product upload/generation, build hydration and reference/build/browser audit with scope isolation | Extend product-specific editing/variants and broader media formats without a second registry |
| Deployment and rollback | Ninja/Cloudflare deployment paths | Not connected | Explicit approval, immutable artifact, post-deploy verification |

## Maturity vocabulary

- implemented: executable code exists and is wired into the claimed path.
- partial: useful code exists, but an important dependency, enforcement point or end-to-end link is missing.
- planned: documented intent only.
- disabled: implementation exists but is deliberately not active.
- unverified: claimed behavior lacks current evidence.
- not_connected: component exists elsewhere but has no working adapter in NyaNinja.

Do not use “integrated” to mean “we have a design or adapter stub”.

## Architectural choices from the comparison

1. **One journal, not one journal per specialist.** Preserve Ninja's single Operator/evidence direction; specialist work writes typed events to the same mission.
2. **One mission engine.** NinjaBuild checkpoints and Serpent task continuity become Operator capabilities, not a second scheduler.
3. **Browser observations become shared evidence.** Serpent's Shadow Loop and Ninja Browser Run inform a single Reality observation contract.
4. **Experiments must be safer than worktrees.** Omega's worktree model is useful for source isolation but not a security boundary. Candidate execution needs an enforced sandbox.
5. **Guard must be enforced at the executor.** Aether-style ALLOW/DENY is only one decision input. The executor consumes a scoped, expiring, single-use permit and records the result.
6. **Evaluation is independent.** Candidate generation and candidate grading must have separate protected contracts and preferably separate verifier execution.
7. **Product quality is multi-dimensional.** Planka's inventory/eval/visual methodology and Ninja's proof receipts combine into journeys, visual evidence, accessibility, performance and functional outcomes.
8. **Assets are outputs, not a second universe.** Asset Studio should emit content-addressed artifacts referenced by the product build graph; no parallel asset registry or job engine.

## Known integration caveats

- Serpent's Omega repair adapter has been observed with OMEGA_RUNNER_WIRED = false; do not claim Omega is callable through Serpent.
- NinjaBuild's remote operator bridge has been observed as NOT_CONNECTED; do not treat it as a working remote executor.
- NinjaBuild Meta-Forge candidate creation has been observed checking old text without applying the proposed edit before evaluation; candidate semantics must be corrected before reuse.
- Omega worktrees are not OS security sandboxes.
- NyaNinja's current run journal and idempotency store are in-memory only.
- Adapter contract v1 validates declarations and method presence only; it is not a runtime registry, sandbox or capability attestation.
- The NyaNinja agent loop is not yet connected to production model, browser, project or sandbox adapters.

This inventory is a design baseline. Each row must gain an exact source path, commit, test or runtime receipt when implementation work begins; maturity must be revised when evidence changes.


## Product experience engineering slice

The existing chat Operator now exposes `workspace_analyze_product_experience`, a bounded SHA-256-checked source inspection tool. It discovers product surface and design/accessibility signals without choosing a framework, template or visual style. The existing `project_build` Browser Run additionally observes the exact signed artifact at representative phone, tablet and desktop viewports and reports horizontal-overflow and semantic/accessibility hints. The same agent turn receives those observations with the screenshot for grounded visual review and repair.

This is a partial capability, not a claim of world-class autonomous product delivery. The source analyzer cannot prove runtime behavior or aesthetics; the viewport scan does not certify WCAG or verify every user journey. The shared R2 asset store now distinguishes game and product scopes. Product assets have no game-object binding and flow through the same build hydration and asset audit; product-specific editing and richer media formats remain incomplete.
