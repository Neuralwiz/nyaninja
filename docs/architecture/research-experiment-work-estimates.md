# Deterministic research experiment work estimates

The work estimator provides a versioned, deterministic upper-bound-style admission
signal for the four bounded simulation adapters:

- `game_world_experiment`
- `game_ecosystem_experiment`
- `mission_habitat_experiment`
- `mission_failure_cascade_experiment`

It derives units only from declared, schema-bounded dimensions. The estimate is
bound by SHA-256 to its adapter ID, estimator version, dimensions, and semantics.

## Important boundary

`workUnits` are **not** CPU measurements, wall-clock time, memory usage, or USD.
They must not be passed to `reserveMissionModelCost` or displayed as money.
The current Mission model-cost budget remains a separate accounting contract.
A future Mission compute/work budget must define reservation, settlement,
idempotency, interruption recovery, and owner/policy authorization before any
experiment is dispatched based on these estimates.

The estimator does not execute tools, grant permissions, create permits, reserve
budget, or mark experiments complete. Adapter execution remains behind the
existing Mission authorization boundary.

## Conservative dimension model

- World: matched baseline/candidate arms × discovery/holdout seeds × scenarios ×
  replay count × bounded tick/action dimensions.
- Ecosystem: discovery runs plus the two sealed holdout runs, multiplied by ticks
  and species work per tick.
- Habitat: discovery runs plus the two sealed holdout runs, multiplied by days
  and a conservative per-day resource/event factor.
- Failure cascade: scenarios × days × declared components, dependencies, and a
  conservative fault-processing factor.

Each adapter has a hard work-unit ceiling. The estimator fails closed on unknown
adapters, malformed dimensions, integer overflow, and estimates above the ceiling.
