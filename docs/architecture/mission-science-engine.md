# Mission Science Engine

> **Scope:** this is the domain-specific Mars habitat experiment and model contract. The broader scientific engineering methodology, evidence gates and future typed-system-graph direction are described in [Autonomous Science & Mission Engineering](autonomous-science-mission-engineering-v1.md). This file owns the concrete Mars model/tool slice and its limitations; it does not define a second Mission runtime. Current implementation claims must be checked against the named source files and tests below.

## Purpose

NyaNinja should grow from a game/world experiment runner into a general, evidence-carrying environment for designing and stress-testing complex missions. The first serious reference problem is a crewed Mars surface habitat, because it forces multiple tightly coupled subsystems to survive for long periods with delayed resupply, constrained mass and power, imperfect repairs, and uncertain environmental conditions.

This is an engineering research direction, not a claim that NyaNinja is flight-qualified, a NASA partner, or a substitute for validated aerospace tools. A simulation result is never a safety certification.

## The distinctive capability: adversarial, evidence-carrying mission design

The system should not merely generate a plausible habitat. It should repeatedly:

1. Translate an owner-approved mission question into explicit requirements, assumptions, boundaries, units, and measurable failure conditions.
2. Build a dependency graph of subsystems and resource flows.
3. Propose multiple designs and operational policies without silently changing the requirements.
4. Run matched discovery experiments, select a candidate using declared criteria, then evaluate only the baseline and selected candidate on sealed holdout scenarios.
5. Search for counterexamples: equipment faults, degraded performance, delayed repairs, dust events, power shortfalls, water losses, crop failures, communication outages, and correlated failures.
6. Minimize each failure into a reproducible scenario and preserve the exact model, parameters, seed, scenario, and result digests.
7. Turn every conclusion into a traceable claim with an evidence level, uncertainty, limitations, and a clear statement of what remains unknown.
8. Carry a validated lesson into another mission only when the model, assumptions, and transfer conditions are compatible.

The goal is not an AI that confidently invents a Mars plan. It is an AI that is unusually good at finding where a plan breaks, showing why, and proving exactly what it tested.

## Architecture: one Mission Core

Do not create a second agent runtime or parallel journal. Mission Science is a domain capability inside the existing Mission Core:

- **Mission contract:** objective, requirements, constraints, units, operating envelope, owner approvals.
- **Model registry:** versioned model identity, equations/transition rules, parameter provenance, validation status, supported ranges, known omissions.
- **Scenario compiler:** turns environmental conditions and injected faults into deterministic, bounded scenarios.
- **Experiment planner:** creates matched discovery/holdout sets, records selection criteria, prevents holdout leakage.
- **Execution:** runs pure bounded models or explicitly authorized external adapters through the existing policy and executor.
- **Verification:** recomputes model and result digests, validates bounds, replay determinism, scenario pairing, and evidence completeness.
- **Evidence ledger:** append-only Mission events; model, input, scenario, run, aggregate and claim digests.
- **Assurance view:** requirement coverage, failure envelope, sensitivity, unresolved assumptions, and evidence level.

Every tool must declare its model scope, risk, capabilities and effects. Pure simulation tools remain read-only with no external effects. External hardware, cloud, or operational integrations require separate explicit policy and approval.

## Implemented first slice

The first executable slice now lives in the existing Mission runtime:

- `src/reality/mars-habitat-model.mjs` — bounded deterministic daily resource-budget model.
- `src/core/mission-habitat-experiment-tool.mjs` — read-only Mission tool with a required journal emitter.
- `test/mars-habitat-model.test.mjs` — deterministic replay, matched-scenario, tamper and journal tests.
- `docs/architecture/mars-habitat-resource-model-v1.md` — exact units, assumptions, disturbance semantics and omissions.

The current model compares a baseline and 1–4 candidates on matched discovery scenarios, selects using discovery metrics only, then evaluates only the baseline and selected candidate on a disjoint sealed holdout set. It tracks stored power, water, oxygen and food reserves, plus a coarse thermal-availability indicator. Fault events cover dust-related generation loss, water leakage, oxygen-generation loss, food-production loss and thermal-availability loss. Its output is explicitly conceptual simulation evidence only. It is not a full habitat model and has no NASA data calibration.

This is a deliberately small first slice. Before using it for any external engineering claim, the next work must add explicit configurable thresholds, parameter provenance, fault/repair and spares/crew-time dynamics, uncertainty analysis, independent benchmark reproduction and comparison against documented test data.

## First vertical slice: Mars habitat resilience model

Build a deliberately small, inspectable model before attempting a high-fidelity digital twin. Use discrete mission days and explicit resource units.

### Initial state variables

- Electrical energy and generation/storage capacity.
- Water inventory, recovery rate, leakage and demand.
- Oxygen inventory, generation/recovery rate and crew demand.
- Food inventory, production, spoilage and crew demand.
- Thermal reserve / heating-cooling power demand.
- Spare-part inventory and repair capability.
- Crew health reserve as a coarse operational indicator, not a medical model.

### Coupled dependencies

Power shortfall can reduce water recovery, oxygen production, thermal control and food production. A failed subsystem can consume spares and crew time. Repair delay can turn a recoverable fault into a cascade. The model must make these dependencies explicit and inspectable rather than hide them in a single “habitat health” score.

### Candidate metrics

- Time to first critical threshold.
- Minimum reserve margin per subsystem.
- Crew-days within the declared operating envelope.
- Number and duration of critical threshold violations.
- Repair backlog and spare-part exhaustion.
- Cascade count and root-cause chain.
- Recovery time after a fault.
- Mass/power/resource cost of the proposed design.

Do not collapse these into one opaque score. Keep metrics separate and declare trade-offs before selection.

### First experiment protocol

- Compare a baseline habitat with 1–4 candidate designs or operating policies.
- Use identical discovery scenarios for every candidate.
- Select using a declared, deterministic lexicographic policy that prioritizes safety constraints before efficiency.
- Evaluate only the baseline and selected candidate on disjoint sealed holdout scenarios.
- Run a separate adversarial search to find counterexamples; do not let the optimizer see holdout outcomes.
- Preserve all scenario IDs, parameter digests, run digests, model version, and selection rationale.
- A candidate that violates a hard safety threshold is not rescued by a better average efficiency metric.

Initial scenarios should be deterministic and bounded: nominal operation, dust-reduced generation, component degradation, water leak, delayed spare delivery, repair delay, crop yield loss, and selected combinations. Correlated and cascading failures should be added only when their assumptions are explicit.

## Evidence levels

Use explicit labels rather than a green/red score that could imply flight readiness:

- **L0 — Concept:** prose or generated design, not executable.
- **L1 — Model execution:** deterministic run with complete inputs and reproducible digest.
- **L2 — Independent verification:** separate verifier recomputes the receipt and checks constraints.
- **L3 — Calibrated model:** parameters compared with named, versioned external measurements or authoritative datasets, with residuals and calibration limits.
- **L4 — Cross-model agreement:** independent model implementations agree within declared tolerances on a defined envelope.
- **L5 — Hardware/test evidence:** linked to documented physical test data with chain of custody and applicable configuration.

These levels are not interchangeable with certification. A higher level applies only to the exact claim and operating envelope it supports. Missing data, out-of-range conditions, failed verification, or incomplete tests remain unknown/inconclusive, never pass.

## Scientific integrity and safety boundaries

- Never invent NASA data, mission requirements, material properties, failure rates, or equipment performance.
- Record source, version, units, retrieval date, transformation, and license for every imported dataset.
- Separate measured values, published estimates, model assumptions, and generated hypotheses.
- Include uncertainty ranges and sensitivity analysis; do not present false precision.
- Make models deterministic where possible and record all randomness.
- Preserve negative results and failed runs.
- Do not let an L1/L2 simulation authorize real spacecraft, habitat, life-support, medical, launch, or crew-safety operations.
- Real-world use requires domain experts, independently validated models, configuration control, and applicable safety/certification processes.

## Implementation sequence

1. **Model contract and units:** typed state, units, constraints, dependencies, thresholds, version and provenance.
2. **Mars habitat kernel:** bounded deterministic day-step model with transparent resource accounting.
3. **Fault and repair engine:** explicit fault injection, repair queue, spare parts, crew-time budget and cascade trace.
4. **Matched experiment protocol:** discovery selection, sealed holdout and independent verification.
5. **Mission integration:** tool registration in the existing Mission runtime, fail-closed append-only receipts, requirement-to-evidence links.
6. **Adversarial researcher:** generate and minimize counterexamples without modifying the model under test.
7. **Calibration adapters:** import real datasets and compare model predictions against documented measurements.
8. **Mission workbench:** visual dependency graph, resource timelines, failure tree, uncertainty and evidence coverage.

The first release should stop after a narrow, reproducible model and honest evidence. It must not pretend to be a complete Mars digital twin.

## Mission Failure Cascade Lab

The same Mission/Reality path now includes `mission_failure_cascade_experiment`: a bounded deterministic model of declared component dependency graphs, injected faults, diagnosis delays, limited repair crew-hours and spare-part inventory. It records outage propagation, repair queue states, unresolved faults and replay-verifiable evidence receipts. This is a scenario experiment only: dependency edges and repair parameters are assumptions supplied to the model, not validated physical causality or empirical reliability rates. See `mission-failure-cascade-lab-v1.md` for the contract and explicit limits.

## Model self-critique and experiment design

`mission_model_adequacy_review` adds a bounded metadata-level review before a model is trusted for a question. The model owner declares a versioned domain, operating envelope and units, supported outputs, required inputs and their provenance, known limitations, and current validation evidence. The research question declares its operating point, requested outputs and decision impact.

The reviewer identifies out-of-envelope values, unsupported outputs, missing inputs, weak provenance and declared evidence gaps. It then proposes a deterministic next experiment such as boundary characterization, input-pedigree resolution, model-scope extension, independent benchmark reproduction, sensitivity analysis or counterexample search. It does not execute those proposals or claim quantified information gain. A safety-critical request is always blocked; even a scoped exploratory review is not engineering approval.

This is the first explicit mechanism for saying "the current model cannot answer that yet" and turning the gap into an evidence plan. See `model-adequacy-review-v1.md`. The next research layer should connect these proposals to versioned experiment templates, source-backed parameter records, and Mission requirement-to-proof coverage, while preserving human approval for scope changes and external experiments.
