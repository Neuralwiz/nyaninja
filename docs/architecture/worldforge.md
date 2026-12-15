# WorldForge — evolutionary simulation foundation

WorldForge is a simulation capability inside the existing NyaNinja Mission runtime. It does not create a second agent, scheduler, journal, project registry or permission system.

## Current vertical slice

1. **World model** — declarative nodes, typed resources, stocks, production, demand, capacities and directed flows. Every resource has an explicit unit. Model-authored executable code is not accepted.
2. **World engine** — deterministic bounded ticks, stable flow ordering and per-resource accounting. Each tick checks:

   `opening stock + accepted production = closing stock + consumption + transfer loss + storage loss + spill`

3. **World Breaker** — bounded declarative stress cases: production outage, demand surge and flow outage. It does not execute arbitrary attack code.
4. **Paired comparison** — baseline and candidate worlds run the same no-change and stress scenarios. The first version requires matching resource, node and flow identities so every scenario has the same meaning in both worlds.
5. **Cross-world transfer** — records a principle as a hypothesis bound to a source comparison and a target world digest. It does not copy code, permissions or mutate the target.
6. **Mission lineage** — models, simulations, break plans, comparisons and transfer hypotheses are recorded in the existing authoritative Mission journal.

## Evidence boundaries

- A simulation is not a physical experiment and is never labeled real-world validated.
- The current stress set is visible to the comparison. It is a paired robustness check, **not** an independently unseen holdout. Generalization claims require a trusted sealed-holdout provider.
- Digests prove payload integrity, not the authenticity of measurements or the validity of physical assumptions.
- Resource units are explicit, but the model does not yet include cross-unit conversion, thermodynamic exergy, spatial constraints, agent behavior, ecology, uncertainty distributions or calibrated real-world models.
- A candidate world is never accepted, promoted or connected to external effects by WorldForge.

## Next evidence-backed stages

- Add a trusted sealed scenario provider with commitment-before-candidate and independently verified reveal.
- Add typed conversion edges with explicit dimensional analysis and conservation contracts.
- Add bounded agent/ecosystem behavior through declarative transition rules, not arbitrary source execution.
- Add calibrated uncertainty, sensitivity analysis and multiple seeded replications.
- Import real datasets and validated domain models; keep synthetic, calibrated, laboratory and operational evidence labels distinct.
- Build a visual world viewer only after the simulation/evidence contracts remain stable.

## Authority

WorldForge can create and compare simulation artifacts. It cannot change Mission goals, Policy, production state, tool permissions or external infrastructure. All consequential actions remain under the existing Policy → Executor → Receipt boundary.
