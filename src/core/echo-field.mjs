const MAX_SIGNALS = 600;
const VALID_SCHEMA = 'nyaninja/mission-dna/v1';
const STATUS_WEIGHT = Object.freeze({ failed: 1, unknown: 0.9, blocked: 0.75, running: 0.25, completed: 0.1 });

function fail(code) { throw new Error(code); }
function clamp(value) { return Math.max(0, Math.min(1, value)); }
function eventClass(event) {
  const name = String(event?.name ?? '').toLowerCase();
  // Preserve the semantic channel before interpreting a failed outcome.
  // A failed verification is still a verification event, not a generic error.
  if (/verif/.test(name) || event?.kind === 'verification') return 'verification';
  if (/fail|error|crash|exception/.test(name) || event?.status === 'failed') return 'error';
  if (/workspace|file|asset/.test(name)) return 'workspace';
  if (/tool|browser|terminal|http/.test(name)) return 'tool';
  if (/plan|task|mission/.test(name)) return 'orchestration';
  return 'other';
}
function severity(event) {
  const status = String(event?.status ?? '').toLowerCase();
  return STATUS_WEIGHT[status] ?? 0.2;
}
function identityKey(event) {
  return [event?.identity?.taskId ?? '', event?.identity?.planDigest ?? '',
    event?.identity?.actionDigest ?? ''].join('|');
}

/**
 * Deterministic, privacy-bounded signal projection over verified Mission DNA.
 * Scores are relative diagnostic features, not physical acoustic energy,
 * probabilities, or causal evidence.
 */
export function projectMissionSignals(snapshot) {
  if (snapshot?.schema !== VALID_SCHEMA || snapshot.chainIntegrity !== 'verified' ||
      !Array.isArray(snapshot.events)) fail('ECHO_SIGNAL_REQUIRES_VERIFIED_MISSION_DNA');
  if (snapshot.events.length > MAX_SIGNALS) fail('ECHO_SIGNAL_EVENT_LIMIT_EXCEEDED');
  const previousByRun = new Map();
  const signals = snapshot.events.map(event => {
    const previous = previousByRun.get(event.runId) ?? null;
    const currentClass = eventClass(event);
    const statusSeverity = severity(event);
    const classChanged = previous !== null && eventClass(previous) !== currentClass;
    const identityChanged = previous !== null && identityKey(previous) !== identityKey(event);
    const statusChanged = previous !== null && previous.status !== event.status;
    const transitionMagnitude = clamp(
      (classChanged ? 0.35 : 0) +
      (identityChanged ? 0.25 : 0) +
      (statusChanged ? 0.25 : 0) +
      (previous && previous.seq + 1 === event.seq ? 0.15 : 0)
    );
    const anomalyScore = Number(clamp(statusSeverity * 0.65 + transitionMagnitude * 0.35).toFixed(6));
    previousByRun.set(event.runId, event);
    return Object.freeze({
      eventId: event.id,
      receiptHash: event.receiptHash,
      runId: event.runId,
      seq: event.seq,
      channel: currentClass,
      status: event.status,
      statusSeverity: Number(statusSeverity.toFixed(6)),
      transitionMagnitude: Number(transitionMagnitude.toFixed(6)),
      anomalyScore,
      features: Object.freeze({
        classChanged,
        identityChanged,
        statusChanged,
        contiguousPreviousReceipt: Boolean(previous && previous.seq + 1 === event.seq)
      })
    });
  });
  return Object.freeze({
    schema: 'nyaninja/echo-signal-projection/v1',
    missionId: snapshot.missionId,
    sourceDnaDigest: snapshot.dnaDigest ?? null,
    method: 'deterministic_event_transition_features',
    interpretation: 'diagnostic_features_not_physical_energy',
    chainIntegrity: 'verified',
    outcomeVerification: 'not_asserted',
    causalConclusion: 'not_asserted',
    signals: Object.freeze(signals)
  });
}

/**
 * Trace backward from a selected receipt using only explicit graph edges.
 * Same-run earlier events are returned separately as chronological context;
 * they are never promoted to causal ancestors.
 */
export function backtraceMissionFailure({ snapshot, graph, targetReceiptHash } = {}) {
  if (snapshot?.schema !== VALID_SCHEMA || snapshot.chainIntegrity !== 'verified' ||
      !Array.isArray(snapshot.events)) fail('ECHO_BACKTRACE_REQUIRES_VERIFIED_MISSION_DNA');
  if (graph?.schema !== 'nyaninja/mission-causal-graph/v1' ||
      graph.sourceDnaDigest !== (snapshot.dnaDigest ?? null) ||
      !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    fail('ECHO_BACKTRACE_GRAPH_MISMATCH');
  }
  if (typeof targetReceiptHash !== 'string' || !/^[a-f0-9]{64}$/.test(targetReceiptHash)) {
    fail('ECHO_BACKTRACE_TARGET_INVALID');
  }
  const target = snapshot.events.find(event => event.receiptHash === targetReceiptHash);
  if (!target) fail('ECHO_BACKTRACE_TARGET_NOT_FOUND');
  const projection = projectMissionSignals(snapshot);
  const signalById = new Map(projection.signals.map(signal => [signal.eventId, signal]));
  const parentsByChild = new Map();
  for (const edge of graph.edges) {
    const bucket = parentsByChild.get(edge.to) ?? [];
    bucket.push(edge);
    parentsByChild.set(edge.to, bucket);
  }
  const visited = new Set([target.id]);
  const queue = [{ id: target.id, depth: 0 }];
  const ancestors = [];
  while (queue.length) {
    const current = queue.shift();
    for (const edge of parentsByChild.get(current.id) ?? []) {
      if (visited.has(edge.from)) continue;
      visited.add(edge.from);
      const node = graph.nodes.find(item => item.id === edge.from);
      if (!node) continue;
      ancestors.push(Object.freeze({
        eventId: node.id, receiptHash: node.receiptHash,
        relation: edge.relation, evidence: edge.evidence,
        graphDistance: current.depth + 1,
        signal: signalById.get(node.id) ?? null
      }));
      queue.push({ id: node.id, depth: current.depth + 1 });
    }
  }
  const chronologicalContext = snapshot.events
    .filter(event => event.runId === target.runId && event.seq < target.seq && !visited.has(event.id))
    .sort((a, b) => b.seq - a.seq)
    .slice(0, 40)
    .map(event => Object.freeze({
      eventId: event.id, receiptHash: event.receiptHash, seq: event.seq,
      relation: 'chronological_context_only',
      signal: signalById.get(event.id) ?? null
    }));
  const rankedAncestors = ancestors.slice().sort((a, b) =>
    (b.signal?.anomalyScore ?? 0) - (a.signal?.anomalyScore ?? 0) ||
    a.graphDistance - b.graphDistance
  );
  const earliestCandidate = ancestors
    .filter(item => item.signal)
    .slice()
    .sort((a, b) => {
      const left = graph.nodes.find(node => node.id === a.eventId);
      const right = graph.nodes.find(node => node.id === b.eventId);
      if (left?.runId === right?.runId) return left.seq - right.seq;
      return a.graphDistance - b.graphDistance;
    })[0] ?? null;
  return Object.freeze({
    schema: 'nyaninja/echo-backtrace/v1',
    missionId: snapshot.missionId,
    target: Object.freeze({ eventId: target.id, receiptHash: target.receiptHash }),
    sourceDnaDigest: snapshot.dnaDigest ?? null,
    sourceGraphDigest: graph.sourceDnaDigest ?? null,
    explicitAncestors: Object.freeze(ancestors),
    rankedSignalPeaks: Object.freeze(rankedAncestors),
    chronologicalContext: Object.freeze(chronologicalContext),
    earliestExplicitAncestorCandidate: earliestCandidate,
    candidateSemantics: 'earliest_recorded_explicit_ancestor_not_proven_root_cause',
    causalConclusion: 'not_asserted',
    outcomeVerification: 'not_asserted',
    forwardReplayRequired: true
  });
}
