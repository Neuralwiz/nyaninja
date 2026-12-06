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

## Failure-to-hypothesis trace graph

Failure intelligence also emits a deterministic causal-evidence graph. It
connects normalized observations to derived signal nodes, then connects those
signals to hypotheses through explicit `supports` or `contradicts` edges.
Observation-to-signal edges are typed as `observed_as` or `flags_binding`.

The graph is an auditable explanation of how evidence was used, not a claim
that an observed module caused a failure. Every hypothesis remains
`unconfirmed`, and the root cause remains `unknown` until a trusted,
independent experiment establishes a discriminating result. Nodes and edges
are sorted and fingerprinted for deterministic comparison across retries.


## Trusted diagnostic execution

A selected diagnostic is dispatched only through a fixed operation registry in
`src/repair/diagnostic-executor.mjs`. Hypothesis prose, action text, model output,
and arbitrary command strings are never passed to a shell. The registry fixes
the operation ID, risk class, execution mode and time budget.

Baseline-evaluator diagnostics reuse the existing pinned evaluator and the
unchanged workspace snapshot. The Bubblewrap executor validates the operation
ID and exact budget, then applies that budget to the sandbox process, boundary
probe and frozen project-test process. The host workspace remains outside the
candidate's write boundary and the executor has no host fallback.

Runtime-specific diagnostics require a separately pinned adapter identity,
a deadline-enforcement declaration, and an exact echo of the operation,
baseline digest, evaluator digest and project identity. Missing adapters,
mismatched receipts, timeouts and incomplete evidence remain
`not_run`, `unknown` or `inconclusive`; they are never treated as success.

Every completed diagnostic stores a digest-bound receipt and a normalized
observation in the evidence graph, Change Capsule, repair episode and repair
loop journal. A trusted result may support or refute one hypothesis, but it
does not by itself set `rootCause` or promote a candidate.
