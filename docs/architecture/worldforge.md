# WorldForge — evolutionary simulation foundation

WorldForge is a simulation capability inside the existing NyaNinja Mission runtime. It does not create a second agent, scheduler, journal, project registry or permission system.

## Current vertical slice

1. **World model** — declarative nodes, typed resources, stocks, production, demand, capacities, directed flows and optional bounded production/demand volatility. Every resource has an explicit unit. Model-authored executable code is not accepted.
2. **World engine** — deterministic bounded ticks, stable flow ordering and per-resource accounting. Each tick checks:

   `opening stock + accepted production = closing stock + consumption + transfer loss + storage loss + spill`

3. **World Breaker** — bounded declarative stress cases: production outage, demand surge and flow outage. It does not execute arbitrary attack code.
4. **Paired comparison** — baseline and candidate worlds run the same no-change and stress scenarios. The first version requires matching resource, node and flow identities so every scenario has the same meaning in both worlds.
5. **Cross-world transfer** — records a principle as a hypothesis bound to a source comparison and a target world digest. It does not copy code, permissions or mutate the target.
6. **Declarative agent policies** — bounded agents have roles, priorities, measurable goals and threshold rules. The policy engine evaluates only observed numeric metrics, resolves conflicting proposals deterministically, and never executes the proposed actions.
7. **Paired replications** — baseline and candidate are run with identical scenario sets and identical seeds. Counter-based seeded variability is keyed by seed, tick, node, resource and channel, so each world receives the same exogenous variation for the same coordinates. Descriptive mean/min/median/max ranges expose sensitivity; they are not presented as confidence intervals or statistical significance. Replication refuses to run unless at least one world declares non-zero variability.
8. **World-to-game bridge** — a verified simulation can produce a model-derived game brief: world topology becomes game systems, resource types become asset requests, simulation metrics become gameplay objectives, and disruptions become playtest scenarios. It does not choose a fixed genre or claim assets/builds exist.
9. **Reality Loop return path** — a brief can accept build-artifact and asset-manifest digests plus per-check browser/playtest/runtime evidence references. Caller-reported observations are journaled separately from simulation evidence and explicitly remain independently unverified until a trusted verifier binds them to actual Browser Run and capture receipts.
10. **Mission lineage** — models, policies, policy evaluations, simulations, break plans, comparisons, replications, game briefs and Reality observations are recorded in the existing authoritative Mission journal.
11. **Chat entry point** — `worldforge_design_game` accepts a bounded baseline/candidate pair (same seed and topology), runs paired simulations and adversarial scenarios, and returns a model-derived playable-world brief plus a 2–6 item `assetSetDraft` shaped for the existing `game_asset_generate_set` tool. It emits a self-verifying `worldforge/brief-binding.json` marker for the project to include before build; the build adapter checks the marker against the exact Mission brief and frozen workspace file hash. The design tool itself does not spend image budget or write files.
12. **Reality return tool** — after `project_build`, `worldforge_record_game_reality` reads the exact later build receipt from the same Mission journal. It requires the build receipt to contain the verified project binding, then binds the artifact digest, asset audit, Browser Run and gameplay claim ledger; caller-supplied statuses cannot replace these receipts. Receipt-derived evidence is not an independent release attestation.

## Evidence boundaries

- A simulation is not a physical experiment and is never labeled real-world validated.
- The current stress set is visible to the comparison. It is a paired robustness check, **not** an independently unseen holdout.
- `evaluateWorldHoldout()` now creates a nonce-bound request for a provider-owned sealed scenario set. The provider receives both world models and an opaque request, but the caller does not supply or receive scenario definitions.
- The runtime accepts a holdout result only when its attestation is structurally bound to the request and a separately injected trusted signature verifier approves it. A hash or self-asserted `sealed` flag is not sufficient.
- If no provider or trusted verifier is connected, the result is `not_run` or `unknown`; it cannot be interpreted as generalization evidence. The provider implementation and its signing/verification key management are not yet connected.
- Digests prove payload integrity, not the authenticity of measurements or the validity of physical assumptions.
- Resource units are explicit, but the model does not yet include cross-unit conversion, thermodynamic exergy, spatial constraints, agent behavior, ecology, calibrated uncertainty distributions or calibrated real-world models.
- Agent decisions are proposals only. The policy engine does not mutate the simulated world; a separate, explicit transition adapter would be required to apply a proposal in a later simulation.
- Repeated seeds are deterministic sensitivity checks only when a model explicitly declares bounded seeded variability. They are not proof of statistical significance or real-world generalization.
- A candidate world is never accepted, promoted or connected to external effects by WorldForge.

## Next evidence-backed stages

- Connect a trusted sealed scenario provider with commitment-before-candidate and independently verified attestation; add provider-side replay protection and independent scenario generation.
- Add typed conversion edges with explicit dimensional analysis and conservation contracts.
- Connect proposal-only agent policies to a separately verified declarative transition system, with resource budgets and causal receipts for each applied transition.
- Add population/ecosystem dynamics with explicit birth, death, carrying-capacity and interaction equations; keep them separate from agent-policy behavior until their conservation and stability properties are tested.
- Calibrate volatility distributions against real datasets; current bounded uniform variation is a synthetic stress model, not an empirically calibrated distribution.
- Import real datasets and validated domain models; keep synthetic, calibrated, laboratory and operational evidence labels distinct.
- A first typed player-action adapter now maps the brief's production, demand and flow controls into the existing scenario event schema. The Mission runtime can replay one such action through the conservation-checked World Engine and journal the exact action and simulation digests. It is not yet wired to the generated game's browser input loop; that integration still needs an explicit client-to-Mission transport and replay/sequence policy.
- Ensure generated game source consumes the exact `worldGraph` and typed interaction controls from the brief, then connect the player-action runtime method through a narrow, authenticated game-session adapter.
- Connect the brief's asset requests to the existing game asset pipeline and Art Bible, retaining source world IDs and manifest hashes in every asset receipt.
- Connect browser build/playtest receipts and Runtime Capture/Evidence Packet digests directly to Reality observations through trusted receipt adapters; caller-supplied references alone remain unverified.
- Build a visual world viewer only after the simulation/evidence contracts remain stable.

## Authority

WorldForge can create and compare simulation artifacts. It cannot change Mission goals, Policy, production state, tool permissions or external infrastructure. All consequential actions remain under the existing Policy → Executor → Receipt boundary.

## WorldForge visual production stages

The WorldForge game brief now proposes a focused Stage A set of two representative world locations and the most consequential resource icon (two assets for a one-node world, three when two locations exist). It does not generate every node, flow effect and resource icon before a playable scene exists. Additional node/flow effects and interface assets remain discoverable through the world brief and should be selected after the first build and visual review reveals a concrete need. This keeps the initial art set coherent and leaves room inside the same project's paid-call budget for a measured second pass.
