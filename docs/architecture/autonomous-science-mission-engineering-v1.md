# Autonomous Science & Mission Engineering — v1

Status: proposed architecture for the existing NyaNinja Mission/Reality runtime.

> **Scope:** this is the cross-domain scientific-method and systems-engineering target contract. The concrete Mars habitat model, experiment tool and failure-cascade lab are specified in [Mission Science Engine](mission-science-engine.md) and its linked model contracts. Keep generic requirements, hazards, model admissibility and evidence gates here; do not duplicate the Mars model's implementation inventory or create a separate science runtime.

## Purpose

Turn a mission question into an auditable engineering investigation:

`question → system model → requirements → hazards → hypotheses → experiments → independent verification → decision`

This is a research and engineering workbench, not a NASA product, endorsed process, flight simulator, certified digital twin, or substitute for domain experts. Every model declares its fidelity, assumptions, calibration status, uncertainty and permitted use.

## Research foundations

The architecture borrows public, generalizable methods and concepts from:

- NASA-HDBK-1009A, Systems Modeling Handbook for Systems Engineering (2025): model-based systems engineering, SysML concepts, stakeholder expectations, ConOps, technical requirements, product verification and validation.
- NASA Systems Engineering Handbook: requirements decomposition, interfaces, trade studies, verification versus validation, lifecycle evidence and risk management.
- NASA Ames Diagnostics & Prognostics / Discovery and Systems Health: physics-based, data-driven and hybrid diagnosis; prognosis; uncertainty management; resource-constrained reasoning; fault-insertion testbeds; health-informed decisions; resilience.
- NASA ECLSS public subsystem descriptions: water recovery, oxygen generation, carbon-dioxide removal, trace-contaminant control, monitoring, storage and distribution.
- NASA SHARP Lab and Prognostics Center of Excellence: controlled experiments, run-to-failure data, fault injection, repeatability and validation of health-management methods.
- NASA's public work connecting model-based systems engineering and fault management: derive fault trees and failure-mode/effects analyses from system design information to support autonomous operations.

These are methodological inspirations and public references. NyaNinja must not imply NASA partnership, access to proprietary NASA models, or NASA validation.

## Core data model

All records belong to one Mission and its append-only journal. Do not create a parallel agent platform.

1. **System model** — versioned component graph. Components have typed ports, units, operating envelopes, dependencies, resource flows and failure modes. Every edge declares direction, units and causal meaning.
2. **Requirements** — uniquely identified, measurable statements with rationale, source, verification method, validation context and acceptance threshold.
3. **Hazards and failure modes** — initiating fault, local effect, propagated effect, detection signal, mitigation, recovery action, severity/likelihood basis and residual risk. Generate FMEA/FMECA and fault-tree views from this graph; do not hand-wave causal links.
4. **Model registry** — model version, equations or executable implementation, domain of validity, fidelity level, parameter provenance, calibration dataset, uncertainty representation, known omissions and intended use.
5. **Hypotheses** — falsifiable claims with predicted observations, competing explanations and an explicit disconfirmation condition.
6. **Experiment protocol** — baseline, interventions, controlled variables, randomization/seed, discovery split, sealed holdout split, stopping rules, metrics and resource budget.
7. **Evidence bundle** — immutable input/model/configuration digests, execution trace, raw and derived outputs, verifier identity/version, uncertainty, limitations and decision record.

## Scientific execution loop

1. Translate the user's goal into measurable mission outcomes and constraints.
2. Build or update the typed system graph. Reject unknown units, missing interfaces and ungrounded parameter values.
3. Derive requirement coverage, hazard chains and candidate observables from the graph.
4. Generate competing hypotheses and candidate designs. Preserve alternatives rather than prematurely selecting one.
5. Select experiments for information gain and risk reduction, subject to compute/time/resource budgets. Keep discovery data separate from sealed holdout evaluation.
6. Execute deterministic or explicitly stochastic models with recorded seeds. Inject single faults, compound faults, degraded sensors, delayed observations and recovery failures.
7. Run independent verification: replay from normalized inputs, recompute digests and metrics, test invariants, check conservation/resource balances, and challenge results with counterexamples.
8. Validate only against evidence appropriate to the stated use. Simulation-only evidence remains simulation-only; it cannot be promoted to hardware or operational readiness.
9. Record the decision, unresolved uncertainty, rejected hypotheses and next experiment in the Mission journal.

## Essential scientific capabilities

### A. Model-based systems engineering

- Typed component/interface graph with explicit units.
- Requirement-to-component-to-test traceability.
- Interface and dependency consistency checks.
- Architecture alternatives and quantitative trade studies.
- Configuration baselines so results can be reproduced against the exact model revision.

### B. Fault management and resilience

- FMEA/FMECA and fault-tree generation from causal model data.
- Fault injection, including simultaneous independent faults and cascading failures.
- Detection, diagnosis, isolation, prognosis and recovery as separate measurable capabilities.
- Health-aware scheduling and graceful degradation.
- Measure recovery time, mission capability retained, resource margin and risk exposure.

### C. Physics-informed models and uncertainty

- Conservation checks for mass, energy and other declared quantities.
- Explicit parameter ranges and provenance.
- Sensitivity analysis to identify dominant assumptions.
- Monte Carlo or bounded interval propagation where appropriate.
- Separate aleatoric variability from epistemic/model uncertainty when the evidence supports that distinction.
- No fabricated calibration data; unknown parameters stay unknown or use clearly labelled illustrative values.

### D. Experimental design

- Baseline and candidate comparison under matched conditions.
- Discovery/holdout separation; candidate selection must not inspect holdout outcomes.
- Adversarial and boundary scenarios.
- Ablation tests to identify which design change caused an improvement.
- Predeclared metrics and acceptance thresholds.
- Negative results and failed experiments are first-class evidence.

### E. Independent verification and validation

- Verification: does the implementation satisfy its specified requirements?
- Validation: does the model or product adequately represent the intended real-world use?
- Independent verifier must not simply trust the model's own success flag.
- A green simulation result must never imply real-world safety, certification or flight readiness.

## First proving ground: Mars surface habitat

Extend the existing conceptual habitat resource model incrementally:

1. Resource accounting: electrical power, water, oxygen, food and thermal loads.
2. ECLSS flows: water recovery, oxygen generation, CO2 removal, trace contaminants, storage and monitoring. Each process needs explicit input/output quantities and assumptions.
3. Electrical distribution: generation, storage, load priorities, degradation and black-start/recovery behavior.
4. Thermal model: heat sources/sinks, storage, insulation and environmental boundary conditions.
5. Crew demand model: explicitly labelled aggregate demand first; no unsupported physiological or medical claims.
6. Fault propagation: dust-related power degradation, leaks, pump failure, sensor drift, stuck valves, contamination and common-cause failures.
7. Resilience experiments: compare redundancy, spares, repair policy, load shedding, reserve sizing and recovery strategies.
8. External validation: compare only against public datasets/specifications with known provenance; record differences and limitations.

The current Mars habitat model is only a conceptual resource-budget screen. It is not a digital twin or a validated ECLSS model. Its outputs are suitable only for software tests and illustrative experiment mechanics.

## Mission evidence gates

- `G0 — Defined`: question, scope, intended use and success criteria are explicit.
- `G1 — Model admissible`: units, boundaries, parameter provenance, assumptions and fidelity declared.
- `G2 — Experiment admissible`: controlled variables, baseline, holdout and stopping rules fixed before execution.
- `G3 — Execution complete`: trace and resource accounting complete; errors and missing data preserved.
- `G4 — Independently verified`: replay, invariants, digests and counterexample checks pass.
- `G5 — Validated for stated use`: external evidence is adequate for the specific intended use.
- `G6 — Decision ready`: residual uncertainty, risk, limitations and alternatives are visible to the human decision-maker.

No gate is inferred from a model-generated claim. Missing evidence yields `unknown` or `not_run`, never pass.

## Implementation sequence

1. Keep the current experiment protocol and Mission journal integration; fix and prove its tests before expanding scope.
2. Add a versioned typed system graph and unit-aware quantity validation.
3. Add requirement traceability and generated FMEA/fault-tree views.
4. Add invariant/conservation check framework and sensitivity analysis.
5. Add fault injection and diagnosis/prognosis benchmark adapters.
6. Add external dataset provenance and calibration workflows.
7. Add visual mission twin views only after the underlying data and evidence contracts are stable.

## Public references

- NASA-HDBK-1009A: https://standards.nasa.gov/node/3111
- NASA Systems Engineering Handbook, fundamentals: https://www.nasa.gov/reference/2-0-fundamentals-of-systems-engineering/
- NASA Diagnostics & Prognostics Group: https://www.nasa.gov/intelligent-systems-division/discovery-and-systems-health/diagnostics-and-prognostics-group/
- NASA Discovery & Systems Health: https://www.nasa.gov/intelligent-systems-division/discovery-and-systems-health/
- NASA ECLSS life-support subsystems: https://www.nasa.gov/reference/jsc-life-support-subsystems/
- NASA SHARP Lab: https://www.nasa.gov/ames/intelligent-systems/sharp-lab/
- NASA IV&V: https://www.nasa.gov/ivv-services/
- NASA MBSE and fault management for autonomous missions: https://science.nasa.gov/science-research/science-enabling-technology/technology-highlights/integrating-model-based-systems-engineering-and-fault-management-to-enable-autonomous-space-missions/
