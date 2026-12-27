# Ninja Sonic

Ninja Sonic is an opt-in, browser-local auditory projection of live Studio activity. It consumes the same normalized phase events that already drive the chat activity timeline; it does not create a second journal, agent, task scheduler, or source of truth.

## First vertical slice

- The Studio header contains an explicit sound toggle. Sound is off by default and Web Audio is initialized only after a user gesture.
- Live tool, workspace, asset, build, stall, handoff, and failure phases map to a small semantic vocabulary: activity, checkpoint, warning, and error.
- Historical replay is silent. High-frequency model narration and generic status chatter are ignored.
- A checkpoint is deliberately not called a verification success. A successful tool/build phase does not prove that the overall mission or artifact is correct.
- Sound synthesis runs in the browser and cannot block, authorize, retry, or change agent execution.
- No microphone input, audio upload, persistent recording, or music-command interpretation is included in this first slice.

## Event contract

The Studio emits a local `nyaninja:sonic-event` browser event with a bounded projection: `phase`, `tone`, `toolName`, `label`, `occurredAt`, and `replay`. It intentionally excludes prompt text, tool arguments, file contents, credentials, and raw journal payloads.

`classifySonicEvent` is deterministic and side-effect free. `createSonicSynth` is a browser audio adapter. The sound toggle is opt-in; unsupported or suspended audio contexts fail closed without affecting the active mission.

## Mission Replay (first session-local slice)

- mission-replay.js captures bounded metadata from the same Studio event contract: mission ID, epoch, sequence, phase and tone, plus an in-memory reference to the owning turn.
- The event list is held in browser memory only (up to 600 events per mission and 12 mission buckets); it is not a durable journal or cross-device history.
- Replayed history is collected for navigation but remains silent in the live Sonic listener. Replay audio is explicitly user-started and time-compressed.
- When a mission is reopened, duplicate receipt identities refresh their in-memory turn target so navigation cannot remain attached to a detached prior DOM tree. Closing the replay dialog with Escape stops playback.
- Selecting an event scrolls to the owning chat turn and, when available, the exact timeline row identified by its stream sequence.
- Prompts, tool arguments, file contents, credentials and raw journal payloads are not copied into the replay store.

## Journal-backed replay projection

The Operator runtime exposes `getMissionReplaySnapshot({ missionId, limit })`, backed by the existing RunJournal. It waits for queued journal appends, verifies the complete SHA-256 chain, then returns a bounded projection (maximum 600 entries) for the requested mission.

- Each item carries run/mission/attempt identity, sequence, event name/status, timestamps, receipt hash and previous hash.
- Event-level mission scope in the journal input takes precedence over run-level mission scope, allowing safe filtering when a run contains multiple mission tasks.
- Prompts, tool arguments, file contents and raw input/output payloads are never copied into the projection.
- A `kind:model` item may include a sanitized `telemetry` object: `inputTokens`, `cachedInputTokens`, `outputTokens`, `reasoningTokens`, `costUsd`, `costSource`, `latencyMs`, `inputBytes`, `cachedShare`, `prefixSharedChars`, `prefixStableShare` and model id. Prompt text, secrets and stream frame types stay out of replay.
- `chainIntegrity: verified` means the journal hash chain validates. It does **not** mean the recorded action or claimed outcome was independently verified. Snapshot `outcomeVerification` is `not_run`, `passed` or `failed` from digest-bound independent verification; each replay item still reports `not_asserted`.
- A corrupt chain fails closed. Truncation is explicit and the snapshot reports both total matching entries and returned entries.
- If a Mission event names a run whose journal is empty, the merged API reports `chainIntegrity: incomplete`; a valid empty chain is not presented as complete mission history.
- The authenticated project route `/v1/projects/{projectId}/missions/{missionId}/replay` discovers the mission's run IDs from its durable Mission events, hydrates each RunJournal, verifies every hash chain, and returns a merged bounded timeline. It is capped at 32 runs, 12,000 journal entries and 600 returned timeline items. The Studio requests it through its existing project-key boundary and blends durable records with live browser events. Durable journal sequence numbers are kept separate from live stream sequence numbers, so the UI never jumps to a coincidentally matching but unrelated chat row. Browser-local events remain useful for immediate navigation while the durable journal is the source for historical replay.

## Next steps

1. Bind replay items to independently verified durable journal receipt references, not only SSE sequence numbers.
2. Add a low-noise activity mixer with per-agent identity only where the event stream exposes trustworthy agent identity.
3. Add explicit verification sonification only when a verifier receipt and its status are present in the event contract.
4. Consider microphone/music control only as a separate, permissioned intent adapter with confirmation before consequential actions.


## Mission DNA and Living Mirrors foundation

Mission DNA is a deterministic structural fingerprint derived from the verified RunJournal, exposed by the unified runtime as `getMissionDnaSnapshot({ missionId, limit })`.

- The snapshot binds the selected mission's bounded event sequence to the source receipt hashes and a canonical SHA-256 digest.
- It exposes only a narrow identity vocabulary (task, plan, action, candidate, result and verification digests) plus explicit correlation, causation and parent-receipt references when those fields were actually recorded.
- A parent receipt is marked resolved only when its hash exists in the same selected mission journal. Missing references remain visible as unresolved; no edge is inferred from timestamps, neighboring events or matching labels.
- `compareMissionDnaSnapshots(left, right)` compares recorded event structure across two verified snapshots. It reports shared and distinct event counts and a structural similarity ratio.
- Structural similarity is not causal evidence, execution equivalence, quality, correctness or a recommendation to promote one run. Both causal and outcome conclusions remain `not_asserted`.
- Prompts, tool arguments, file contents, credentials and raw journal payloads are excluded. The projection is bounded to 600 events and fails closed if journal integrity cannot be verified.

This is the foundation for Living Mirrors: future synchronized views can align explicitly linked receipts, show unmatched events and expose divergence without manufacturing a shared timeline. A later schema revision can add stronger cross-run identity only when the runtime records stable correlation IDs at the moment work is created.


## Mission DNA and explicit causal graph

The unified Operator runtime exposes three read-only projections:

- `getMissionDnaSnapshot({ missionId, limit })` creates a deterministic, bounded fingerprint from a verified RunJournal.
- `compareMissionDnaSnapshots(left, right)` compares recorded event structure across two verified snapshots. Structural similarity is not quality, equivalence, causality or promotion evidence.
- `getMissionCausalGraph({ missionId, limit })` projects explicit references into a graph of receipt nodes and relationship edges.

The graph currently admits only two edge types:

1. `explicit_causation`: a recorded event's `causationId` matches another event's recorded `correlationId`.
2. `parent_receipt`: a recorded `parentReceiptHash` exactly matches another receipt hash in the selected snapshot.

Missing references are retained as unresolved rather than guessed. A bounded snapshot may intentionally omit a referenced parent; the graph reports that as unresolved. No relationship is inferred from timestamps, neighboring events, shared labels or matching task IDs.

The graph is a structural map, not a causal verdict. Both `causalConclusion` and `outcomeConclusion` remain `not_asserted`. The next integration step is to issue stable correlation IDs at task creation and propagate explicit causation references through the scheduler, workspace integration and independent verification receipts.


### Runtime-issued task lineage

The Mission task scheduler now receives a stable correlation identity when each task event is journaled. The identity is a bounded SHA-256-derived token over the recorded mission, compiled plan digest and task ID; it contains no prompt or tool arguments. Consecutive journaled events for that same task carry the previous task-event receipt hash as `parentReceiptHash`.

This makes the task lifecycle directly traversable in Mission DNA and the causal graph: task-start, deferred/approval/blocked transitions, and completion can be connected by exact receipt references. The runtime awaits each event write before the scheduler advances, while preserving the existing fail-closed journal-write error handling. Task receipt chains are scoped by the correlation identity, not merely by task ID, so repeated task names across missions or plans cannot be accidentally joined.


## Echo Field — deterministic signal projection and backtrace (Phase 1)

Echo Field begins as a deterministic diagnostic projection over verified Mission DNA; it does not ingest audio, alter the journal, or claim to reverse physical time.

- `projectMissionSignals(snapshot)` converts each bounded DNA event into a privacy-safe feature vector: event channel, recorded status severity, transition magnitude, and explicit transition flags. The score is a relative diagnostic feature, not physical acoustic energy, a probability, or a root-cause score.
- Transition magnitude is derived only from recorded event-class, identity and status changes, plus same-run sequence adjacency. File counts or other raw activity counts are not mislabeled as Shannon entropy.
- `backtraceMissionFailure({ snapshot, graph, targetReceiptHash })` walks backward only over explicit edges already admitted by the Mission Causal Graph. Earlier same-run events without an explicit edge are shown separately as chronological context, never as causal ancestors.
- Ranked signal peaks are investigation hints. The earliest explicit ancestor is only a candidate, not a proven root cause. The result always sets `causalConclusion: not_asserted` and `forwardReplayRequired: true`.
- Runtime access is exposed as `getMissionEchoSignals({ missionId, limit })` and `backtraceMissionReceipt({ missionId, limit, targetReceiptHash })`. Both reuse the authoritative RunJournal → Mission DNA → Causal Graph path; no parallel history store is introduced.

Phase 2 may compare event-sequence features across verified runs, but similarity must be stratified by compatible Mission DNA context and evaluated against both failed and successful controls. Phase 3 resonance memory must remain candidate/proven/decayed, publish support and false-positive measurements with uncertainty, and only focus Backtrace. It may never independently authorize a repair or assert causality; a repair still requires independent verification and forward replay.


## Echo Field — cross-run temporal tomography (Phase 2 foundation)

`analyzeEchoTomography({ runs, context, maxN, window, minSupport })` compares bounded pre-anchor event n-grams across caller-supplied failed and control cohorts.

- Every Mission DNA snapshot is independently checked by recomputing its canonical SHA-256 digest before analysis. Event windows are bounded, anchors must share the same recorded kind/name, and the caller must provide an exact context object (for example runtime family, task type, toolchain and evaluator version).
- The analysis reports motif support rates, Wilson 95% intervals, risk differences and exploratory two-sided Fisher exact p-values. It deliberately does not claim statistical significance: p-values are unadjusted, multiple-testing correction is not applied, and small cohorts are weak evidence.
- Cohort labels are caller-asserted and are not independently verified mission outcomes. Context is also caller-supplied; the analyzer does not silently infer that two environments are equivalent.
- The output has no repair authority, cannot admit anything into Resonance Memory, and never asserts causality or outcome truth. It is an investigative comparison only.
- Runtime exposes the pure analysis as `analyzeMissionEchoTomography(input)`; snapshots still come from the authoritative journal-backed DNA API.

This creates a first cross-run “echo” lens without prematurely introducing persistent memory. The next safe step is to source cohort labels and context digests from independently verified evaluation receipts, then add held-out validation and multiplicity correction before any candidate signature can be considered for long-term storage.


Tomography integrity refinement: each cohort member must be a distinct, single-run Mission DNA snapshot. Duplicate DNA digests and duplicate run IDs are rejected to prevent accidental pseudo-replication from inflating support rates. The output preserves each cohort member's mission/run IDs, DNA digest and anchor receipt hash so every aggregate can be traced back to its exact source evidence.


Statistical guardrail: the tomography engine now applies Benjamini–Hochberg false-discovery-rate adjustment across all observed motifs it tests. The report exposes adjusted q-values, while the returned shortlist is filtered only after correction by the minimum failure-cohort support threshold. This does not cure caller-mislabeled cohorts, confounding, small-sample instability, or context mismatch; no q-value is treated as causal proof or automatic Resonance Memory admission.
