# Bounded ecosystem experiment protocol

The ecosystem experiment capability extends the deterministic Reality experiment foundation with a second, explicitly scoped simulation substrate.

## Model

A world has a finite resource pool, a regeneration rate and 1–6 population groups. Each group declares an initial population, resource consumption, reproduction rate and resilience. Each tick applies bounded environmental pressure, resource regeneration, proportional resource competition, population growth/decline and extinction tracking.

This is a deterministic resource-competition model. It is not a biological simulator, agent society, general-purpose physics engine or game engine.

## Experiments

One baseline and 1–4 candidate configurations run against matched discovery and holdout seed sets. The seed sets must be disjoint. The result includes per-run trace digests, per-arm digests, aggregate population/resource/collapse measures and a top-level SHA-256 digest. The Mission adapter verifies the envelope before returning a compact receipt and emitting an observation event.

## Evidence boundary

Results are admitted only as `simulation_evidence_only`; causal lessons remain `not_admitted`. A promising result is a hypothesis for further work, not proof of stability or quality. Real games still require their own build, asset audit, Browser Run and playtest evidence.
