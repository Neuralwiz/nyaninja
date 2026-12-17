# Deterministic research experiment work estimates

The work estimator provides a versioned, deterministic admission estimate for four bounded simulation adapters:

- `game_world_experiment`
- `game_ecosystem_experiment`
- `mission_habitat_experiment`
- `mission_failure_cascade_experiment`

It derives units from declared, schema-bounded dimensions. The estimate is content-addressed to its adapter ID, estimator version, dimensions, and semantics.

## Important boundary

`workUnits` are **not** CPU measurements, wall-clock time, memory usage, or USD. They must not be passed to `reserveMissionModelCost` or displayed as money. The current Mission model-cost budget remains a separate accounting contract.

A SHA-256 digest detects accidental or subsequent mutation of the estimate. It is **not** a signature, provenance attestation, permission, or proof that the estimate came from a trusted runtime. The verifier also checks the registered adapter, version, exact dimension schema, arithmetic consistency, and adapter ceiling. Trusted execution must still bind the estimate to the exact committed Mission plan and independently enforce policy.

The estimator does not execute tools, grant permissions, create permits, reserve budget, or mark experiments complete. Adapter execution remains behind the existing Mission authorization boundary.

## Conservative dimension model

- World: baseline/candidate arms × discovery/holdout seeds × scenarios × deterministic replay × bounded tick/action dimensions.
- Ecosystem: discovery runs plus two sealed holdout runs, multiplied by ticks and species work per tick.
- Habitat: discovery runs plus two sealed holdout runs, multiplied by days and a conservative per-day resource/event factor.
- Failure cascade: scenarios × days × declared components, dependencies, and a conservative fault-processing factor.

Each adapter has a hard work-unit ceiling. The estimator fails closed on unknown adapters, malformed dimensions, integer overflow, and estimates above the ceiling. The verifier repeats the structural, arithmetic and ceiling checks; digest validity alone is never treated as authorization.
