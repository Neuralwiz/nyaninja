# Executable Specialist Research Cycle v1

> This is the concise runtime behavior reference for the specialist research cycle. The broader design and scientific limitations are described in [Autonomous Research Loop v1](autonomous-research-loop-v1.md); role isolation requirements are specified in [Specialist Research Role Protocol v1](specialist-research-role-protocol-v1.md). These are contracts for one Mission runtime, not three separate subsystems.

## Runtime behavior

`mission_research_role_run` uses the model adapter already selected by the current Mission runtime. It performs four bounded, tool-free calls:

1. Hypothesis scout A and hypothesis scout B run concurrently with the same question, evidence, constraints and budget. Neither receives the other scout's output.
2. The adversarial reviewer receives both validated scout outputs and attempts to falsify them.
3. The experiment designer receives the hypotheses, adversarial challenges, unresolved knowledge gaps and budget, then proposes bounded tests with numeric acceptance criteria and units.

The existing deterministic research-plan compiler validates the generated hypotheses, evidence references, challenges, experiment definitions and budget before a plan receipt is emitted. Invalid or malformed model output fails closed.

## Cost and execution boundaries

- One role cycle per Mission agent run by default.
- Exactly four model calls per completed cycle; the two scouts execute in parallel.
- Every role call has no tools and receives a bounded prompt.
- The configured local Ollama/Qwen adapter is used by default. If it is unavailable, the cycle fails; it does not fall back to xAI.
- Paid xAI research calls require the explicit research-only setting `MISSION_RESEARCH_ALLOW_PAID_MODEL=true`, even if the main chat or legacy SubNinja already uses xAI. Each call then uses the existing Mission model-cost reservation mechanism.
- The cycle timeout and cancellation signal cover all four stages.
- A role cycle is a proposal generator, not an experiment executor. It does not collect external data, perform physical actions or mark a plan approved/running/completed.

## Verification and memory

The cycle emits per-role output digests and a cycle digest. The resulting plan must still pass the independent numeric verifier after experiment execution. Only independent verification receipts should be supplied to Research Memory. Falsifications and inconclusive results remain first-class outcomes and should drive the next design request.

## Limitations

This version executes the four model-backed proposal roles. The independent verifier and memory curator remain deterministic Mission tools rather than separate model calls; that separation is intentional because model-generated verification must not decide whether its own claims passed. Automatic retrieval of prior research receipts from Mission journal history remains a follow-up integration.
