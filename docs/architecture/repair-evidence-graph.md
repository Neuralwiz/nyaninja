# Cross-surface repair evidence graph

SelfRepair consumes a deterministic evidence graph for build, runtime, browser,
gameplay and project diagnostics alongside candidate evaluator results.

## Contract

- Observations are descriptive, bounded and treated as untrusted input.
- Observations are deduplicated by canonical semantic content.
- Artifact, source commit and workspace revision bindings are compared with the
  active repair identity. A mismatch is stale; a missing binding is unbound.
- Stale or unbound evidence is never upgraded to current evidence.
- Failed external observations become falsifiable diagnostic hypotheses; they
  do not establish a root cause.
- The graph fingerprint participates in failure identity, so retries detect
  meaningful changes in real-world evidence rather than only candidate patches.
- The graph is passed into the next proposal as structured context and retained
  in repair-loop evidence.

Evidence remains advisory until a trusted evaluator or independent verifier
reproduces it against the exact current artifact.
