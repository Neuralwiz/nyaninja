# Cognitive attention arbitration

## Purpose

The Cognitive Attention Engine is a deterministic executive function inside the existing NyaNinja Operator runtime. It ranks bounded signals so the agent can decide what deserves focus, what should remain monitored, and when a high-confidence, evidence-backed safety or urgency signal should interrupt the current focus.

It is not a scheduler, autonomous worker, mission owner, memory store or permission system.

## Inputs and scoring

Each signal has a stable ID, kind, active/resolved/stale status, six bounded 0–100 dimensions (severity, urgency, impact, confidence, freshness and goal relevance), and up to eight provenance-labelled evidence references.

The score is deterministic:

`0.22 × severity + 0.20 × urgency + 0.20 × impact + 0.16 × confidence + 0.10 × freshness + 0.12 × goal relevance`

Ties are resolved by stable signal ID. Resolved and stale signals are excluded. Inputs are bounded to 48 signals and duplicate IDs are rejected.

## Interrupt discipline

An interrupt is eligible only when:
- a safety signal has severity ≥70 and confidence ≥75%; or
- any signal has severity ≥90, urgency ≥85 and confidence ≥85%;
- and at least one evidence item is explicitly marked observed.

Inferred and synthetic evidence can contribute to monitoring and prioritization but cannot trigger an interrupt. This is a conservative policy, not a claim that the evidence is independently verified; callers must preserve the evidence provenance contract.

## Runtime integration

`createNyaNinjaRuntime().evaluateCognitiveAttention(input)` evaluates the signals and appends `cognition.attention_evaluated` to the same RunJournal used by Operator, Mission Twin and tool execution. The returned receipt binds the decision to the journal hash chain.

The engine only recommends a focus. It does not interrupt an executing mission, invoke tools, change mission state, mutate memory or grant authority. A future executive controller can consume the decision through existing mission controls and approval gates.

## Deliberate limitations

- No background heartbeat or event subscription is introduced.
- No signal producer is presumed; only real caller-supplied observations are ranked.
- No automatic action is taken from a score.
- This is not human-like emotion, consciousness or general intelligence.

## Automatic attention and experience consolidation

After a successful agent run or mission task graph execution, the runtime automatically evaluates journal-derived attention and consolidates a bounded episode summary. The summary is idempotent for an unchanged source receipt set and is appended to the same RunJournal.

Consolidation records outcome counts and recurring action signatures with receipt hashes. It deliberately makes no causal claims, promotes no strategies, and writes nothing to Project Memory. Causal learning remains a separate, stricter path requiring matched experiments, independent verification and holdout replication. This separation prevents a descriptive retrospective from silently becoming a learned rule.

## Predictive Reality Loop

The Predictive Reality Loop records bounded forecasts in the same append-only RunJournal and resolves them only against explicit observed evidence within the declared forecast horizon. A forecast is not a fact, and an inferred or synthetic observation cannot settle it.

Each prediction has a stable ID, project scope, proposition, mutually exclusive outcome IDs with probabilities summing to one, a context digest, and a time horizon. Resolution records the exact prediction receipt hash, observed evidence reference and digest, selected outcome, assigned probability, and multiclass Brier score.

The calibration summary is descriptive. It reports recorded, resolved and pending counts, mean Brier score and a simple hit rate. It deliberately makes no calibration claim below 20 resolved predictions and never automatically changes model confidence, policy, strategy or memory. A future learning controller must use this scored history together with independent evaluation and holdout evidence before changing behavior.

## Metacognitive confidence diagnostics

A correct answer and a well-calibrated confidence estimate are different things. The prediction ledger therefore also records logarithmic loss for the observed outcome and, once enough examples exist, compares the confidence of the most likely outcome with its empirical accuracy.

The confidence profile uses ten fixed probability bins. It is exposed only as a diagnostic when there are at least 20 resolved forecasts and every populated bin contains at least five examples; otherwise the expected calibration error remains unavailable. This prevents a handful of lucky or unlucky predictions from becoming a self-belief.

This is a functional analogue of metacognitive monitoring, not a model of subjective awareness. It does not change policy, memory, strategy, permissions or execution authority. Any future adaptation must be evaluated separately on independent holdout evidence.

 
## Calibration integrity and fail-closed summaries

Calibration summaries verify the journal chain, reject duplicate forecast identities, recompute each forecast digest from its immutable recorded payload, reject duplicate resolutions, and require each resolution to reference the exact forecast receipt hash. Observed evidence references and timestamps must remain inside the original forecast horizon. Scores are recomputed from the forecast distribution and resolved outcome rather than trusted from stored summary fields. Ambiguous or detached records invalidate the diagnostic instead of silently improving or degrading the reported metrics.

## Current action feedback

Attention and PHANTOM use the latest outcome per kind, tool, recorded contract and journal input. Duplicate deliveries, strategy advice and freeze notices cannot clear a failed check. Historical event totals retain all receipts. The posture controller refreshes the attention subset while external sensors retain their TTLs.

The runtime embeds a bounded summary and projection digest in existing model receipts. Direct Operator observations create no extra model calls or per-observation receipts. This establishes journal consistency only. Independent project verification, authorization, idempotency and approval still apply.
