# Mission Failure Cascade Lab — v1

## Purpose and admission

The Failure Cascade Lab is a deterministic scenario simulator for exploring how explicitly declared component dependencies, injected faults, diagnosis delays, spare inventory and limited repair labour interact. It is an experiment inside the existing Mission evidence path, not a second agent runtime.

Its admission label is `deterministic_scenario_simulation_only`. It is not a digital twin, validated reliability prediction, safety case, life-support design, or flight-operations tool.

## Model contract

- A configuration contains 1–24 components, at most 64 directed dependency edges, daily crew-hours and explicit spare-part counts.
- Each component has an owner-supplied criticality label (1–5), repair labour estimate, diagnosis delay and optional spare-part identifier.
- An edge `from -> to` means that `to` depends on `from`. A failed or unrepaired component therefore makes its transitive dependents unavailable. Cycles are rejected.
- Each scenario injects at most one fault per component, on an explicit day. Scenarios are deterministic and bounded to 365 days.
- Repair candidates are ordered by criticality descending, then fault day ascending, then component ID. The scheduler consumes the named spare when a repair starts and allocates the remaining daily crew-hour budget. Jobs can span multiple days.
- The trace records injected faults, propagated unavailability, crew-hour use, remaining spares and each repair job's state: diagnosing, awaiting_spare, queued_for_crew, in_repair or repaired.

## Outputs and evidence

Each run reports first outage day, outage days, critical outage days, component outage-days, repairs completed and unresolved fault IDs. Each run has a trace digest and evidence digest. The experiment contains normalized inputs, per-run evidence and an experiment SHA-256. The verifier replays the full experiment from the included inputs and compares the canonical result before the Mission adapter emits its observation receipt.

## Explicit limits

The dependency graph is an explicit modelling assumption, not discovered physical causality. Criticality labels, repair durations, diagnosis delays, crew-hour availability, spare inventory and fault scenarios are user-supplied; the tool does not invent empirical failure rates. It does not model physical degradation, fault probabilities, diagnostic uncertainty, repair quality, task switching, crew fatigue, environmental effects, component common-cause failures, logistics or real hardware behaviour. It must not be used to infer the reliability or safety of a real habitat or spacecraft.

## Next validation work

A credible next stage requires parameter provenance, independent benchmark cases, a second implementation for selected cases, sensitivity and uncertainty characterization, and comparison against suitable referent data. NASA-STD-7009B and NASA-HDBK-7009B are useful public process references for model credibility, verification, validation, input pedigree and uncertainty; this project does not claim compliance or endorsement.
