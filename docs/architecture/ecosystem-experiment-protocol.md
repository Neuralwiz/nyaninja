# Bounded ecosystem experiment protocol

The ecosystem experiment capability extends the deterministic Reality experiment foundation with a second, explicitly scoped simulation substrate.

## Model

A world has a finite resource pool, a regeneration rate and 1–6 population groups. Each group declares an initial population, resource consumption, reproduction rate and resilience. Each tick applies bounded environmental pressure, resource regeneration, proportional resource competition, population growth/decline and extinction tracking.

This is a deterministic resource-competition model. It is not a biological simulator, agent society, general-purpose physics engine or game engine.

## Experiment protocol: discovery, selection, sealed holdout

One baseline and 1–4 candidate configurations run against the same discovery seeds and the same pressure schedule. Candidates are ranked using discovery evidence only, with an explicit lexicographic resilience rule:

1. Lower collapse rate.
2. Higher mean living population-group count.
3. Higher mean remaining resources.
4. Higher mean final population.
5. Stable candidate ID as the final tie-breaker.

Only the baseline and the discovery-selected candidate are evaluated on the disjoint holdout seed set. Non-selected candidates never receive holdout runs. This keeps holdout evaluation out of candidate selection rather than merely labelling a second set of scores.

The experiment includes per-run trace digests, per-arm digests, aggregate metrics, seed sets, selection ranking and a top-level SHA-256 digest. The verifier checks nested run evidence, arm aggregates, seed isolation, discovery ranking and the baseline/selected-candidate holdout pairing before the Mission adapter returns a receipt.

## Mission and quality review

The `game_ecosystem_experiment` adapter requires the existing Mission journal emitter. If journaling cannot be invoked, the tool fails closed rather than returning an unjournaled success receipt.

The compact receipt exposes the experiment digest, discovery selection, and holdout arm digests. When relevant to a project objective, the Quality Director can cite the experiment digest and the baseline/selected holdout arm digests as `simulation` evidence. Discovery arms explain selection; they are not holdout validation.

## Evidence boundary

Results are admitted only as `simulation_evidence_only`; causal lessons remain `not_admitted`. A promising result is a hypothesis for further work, not proof of stability or quality. This model does not prove biological accuracy, general agent-society behavior, ecological stability, fun or gameplay. Real games still require their own build, asset audit, Browser Run and playtest evidence.
