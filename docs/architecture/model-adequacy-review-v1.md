# Model Adequacy Review — v1

## Purpose

`mission_model_adequacy_review` checks whether a research question fits a declared model contract and whether its declared evidence is sufficient for the stated decision impact. It is the first explicit self-limitation capability in Mission Science.

It does not inspect equations, infer scientific truth, estimate probabilities, validate a digital twin or execute proposed experiments. It audits metadata supplied with the model and question.

## Inputs

A versioned model manifest declares:
- domain and supported operating envelope, with units;
- supported output identifiers;
- required input identifiers and provenance class;
- known limitations;
- evidence level, benchmark count, independent-verification status and sensitivity status.

Each required input is labelled measured, published_estimate, assumption, generated_hypothesis or missing. A source reference may identify the record used. The reviewer never upgrades an assumption into a measurement.

The question declares an operating point, requested outputs and decision impact (exploratory, engineering or safety_critical).

## Findings and disposition

The review identifies operating points outside or absent from the declared envelope, unsupported outputs, required values not supplied, weak/missing provenance, known limitations and declared validation gaps. A safety-critical request is always blocked by this reviewer. An exploratory review can be scoped only when there are no blocking metadata gaps; even then the result is not engineering approval.

## Proposed next experiments

The reviewer produces an ordered, deterministic list of experiment designs:
1. characterize a model boundary;
2. resolve parameter pedigree;
3. extend model scope for unsupported outputs;
4. reproduce independent benchmark cases;
5. characterize sensitivity and uncertainty;
6. challenge the declared envelope with bounded counterexample searches.

These are proposals, not executed tests. The system does not claim quantified information gain: no probability distributions or empirical priors are assumed. Each proposal names the evidence needed to close the gap.

## Evidence and limits

The normalized review is replayed by the verifier, hashed and emitted as `mission.model_adequacy_reviewed` through the existing Mission journal. The tool is read-only and declares no external capabilities or effects. The receipt is metadata-review evidence only, not a scientific validation result or safety case.
