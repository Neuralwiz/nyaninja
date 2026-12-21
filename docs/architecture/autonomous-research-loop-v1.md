# Autonomous Research Loop v1

> This is the overview and scientific-integrity contract for research inside the existing Mission runtime. See [Executable Specialist Research Cycle v1](executable-specialist-research-cycle-v1.md) for the concrete call sequence and [Specialist Research Role Protocol v1](specialist-research-role-protocol-v1.md) for role-isolation rules. Do not create a parallel research scheduler, agent runtime or memory store.

The research loop is implemented inside the existing NyaNinja Mission runtime. It is not a second agent platform.

## Specialist role execution

When a local Ollama model is configured, `mission_research_role_run` performs four bounded, tool-free model calls:

1. Two hypothesis scouts run in parallel with identical question/evidence/constraint inputs and isolated contexts. Neither sees the other's output.
2. An adversarial reviewer receives both scout outputs and proposes counterexamples and discriminating tests.
3. An experiment designer receives the hypotheses, adversarial challenges, supplied knowledge gaps and declared budget, then proposes bounded tests with numeric criteria and units.

The deterministic plan compiler validates all generated proposals before a plan receipt is emitted. Each role has an output digest; the cycle has a replay-verifiable digest. One cycle is allowed per agent run. A failed role aborts its sibling call. The model adapter is the one already selected by Mission: local Ollama/Qwen is the default research path; paid xAI research requires the explicit `MISSION_RESEARCH_ALLOW_PAID_MODEL=true` setting and uses the existing Mission model-cost reservation mechanism. There is no automatic paid-provider fallback.

`mission_research_role_protocol` only compiles role briefs and information boundaries. It does not invoke models.

## Verification and Research Memory

- `mission_research_independent_verify` recomputes predeclared numeric acceptance criteria from separately supplied observations linked to measured or published evidence. Missing observations or unit mismatches remain unknown; criteria failures are recorded as falsified. It does not authenticate source files or sensor calibration.
- `mission_research_memory_update` accepts bounded prior cycle receipts and explicit candidate follow-up experiments. It preserves successful, falsified and inconclusive outcomes; turns missing observations/unit mismatches into knowledge gaps; can close explicitly metric-linked gaps after a successful verification; suppresses accidental repeat experiment IDs while allowing justified replications; and ranks candidates by declared gap coverage and budget.
- Research Memory hydrates independently verified receipts from the current Mission journal when the caller omits prior cycles. Compact journal capsules keep those receipts recoverable after `boundedPayload`. Truncated plan bodies are not reconstructed from model prose.

## Plan and execution boundary

The plan compiler accepts at least two hypotheses and one bounded experiment proposal. It validates evidence references and experiment identifiers, and ranks proposals deterministically by budget admissibility, adversarial challenge coverage, declared cost and stable identifier. This is prioritization, not estimated information gain.

The plan starts in `proposed`. The lifecycle transition tool is deliberately unavailable in the default runtime until a trusted owner-approval and execution-permit verifier is wired in. A model-provided 64-character digest is not treated as proof of owner approval. Generic approved experiment execution is also not yet connected: domain tools can run their own bounded read-only simulations, but arbitrary research-plan experiment descriptions are not executed as code or external actions.

External data collection, physical actions, paid calls and model-scope changes remain approval-gated. No research role may bypass the Mission policy layer.

## Scientific limits

- Agent-authored hypotheses, challenges and experiment designs are unverified proposals, never evidence.
- A `criteria_satisfied` verdict is limited to the declared numeric criteria and supplied observations; it is not scientific truth or safety approval.
- Mars habitat and failure-cascade experiments are conceptual deterministic models, not calibrated digital twins, life-support designs, crew-safety assessments, NASA-endorsed results or flight qualifications.
- This is not a safety case, engineering approval or flight-operations system.
