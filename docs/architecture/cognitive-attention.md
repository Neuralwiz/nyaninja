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
