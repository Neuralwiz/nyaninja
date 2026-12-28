// Transport success never overrides an explicit semantic failure, partial result,
// blocked execution or unknown outcome. Unknown statuses do not establish success.

const TRANSPORT_SUCCESS = new Set(['ok', 'passed', 'completed', 'succeeded']);
const TRANSPORT_FAILURE = new Set(['failed', 'error', 'errored']);
const SEMANTIC_FAILURE = new Set([
  'failed', 'failure', 'error', 'errored', 'no_effect', 'stale_ref', 'unexpected'
]);
const SEMANTIC_PARTIAL = new Set(['incomplete', 'partial']);
const SEMANTIC_BLOCKED = new Set([
  'blocked', 'needs_approval', 'awaiting_approval', 'awaiting_input', 'needs_human'
]);
const SEMANTIC_UNKNOWN = new Set([
  'unknown', 'not_run', 'timed_out', 'cancelled', 'output_redacted'
]);
const SEMANTIC_SUCCESS = new Set([
  'ok', 'passed', 'completed', 'succeeded', 'commands_passed',
  'applied', 'saved', 'inspected', 'checked_out', 'dirty', 'clean', 'registered',
  'observed', 'produced', 'candidate_stored', 'measured', 'packaged'
]);

const SOURCE_TOOLS = new Set(['github_inspect_source', 'github_inspect_public_source']);
const TEST_INVOKE = /(?:^|[\n;&|])\s*(?:node --test\b|npm test\b|npm run test\b|(?:python3? -m )?pytest\b|cargo test\b|go test\b)/;

function terminalTapFailed(entry) {
  const command = entry?.input?.command;
  if (typeof command !== 'string' || !TEST_INVOKE.test(command)) return false;
  const output = entry?.output && typeof entry.output === 'object' ? entry.output : {};
  const text = [output.stdout, output.stderr].filter(value => typeof value === 'string').join('\n');
  return /(?:^|\n)not ok \d+/.test(text) || /(?:^|\n)# fail [1-9]\d*/.test(text);
}

function normalize(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : null;
}

function semanticStatus(entry) {
  const output = entry?.output && typeof entry.output === 'object' && !Array.isArray(entry.output)
    ? entry.output : {};
  if (SOURCE_TOOLS.has(entry?.name) && (output.sourceRead === false || output.status === 'incomplete')) {
    return 'incomplete';
  }
  if (output.ok === false) return 'failed';
  if (Number.isSafeInteger(output.exitCode) && output.exitCode !== 0) return 'failed';
  if (output.success === false) return 'failed';
  // A compound or product-source test can print TAP failures while the recorded
  // exit code is still 0. The assertion text is the failure evidence.
  if (entry?.name === 'terminal_exec' && terminalTapFailed(entry)) return 'failed';
  if (entry?.name === 'terminal_exec' && output.workspaceSync?.complete === false) return 'incomplete';
  return normalize(output.status);
}

/**
 * Classify a tool receipt without letting outer transport status hide the
 * semantic result. Categories:
 *   success  — transport and semantic outcome both succeeded
 *   failure  — explicit failed effect
 *   partial  — incomplete or partial completion
 *   blocked  — execution stopped for approval, policy or a blocker
 *   unknown  — timeout, cancellation, missing status or unrecognized status
 */
export function classifyToolOutcome(entry) {
  const outer = normalize(entry?.status);
  const inner = semanticStatus(entry);

  if (TRANSPORT_FAILURE.has(outer) || SEMANTIC_FAILURE.has(inner) || SEMANTIC_FAILURE.has(outer)) {
    return 'failure';
  }
  if (SEMANTIC_BLOCKED.has(outer) || SEMANTIC_BLOCKED.has(inner)) return 'blocked';
  if (SEMANTIC_PARTIAL.has(outer) || SEMANTIC_PARTIAL.has(inner)) return 'partial';
  if (SEMANTIC_UNKNOWN.has(outer) || SEMANTIC_UNKNOWN.has(inner)) return 'unknown';

  if (TRANSPORT_SUCCESS.has(outer)) {
    if (inner == null) return 'success';
    if (SEMANTIC_SUCCESS.has(inner)) return 'success';
    if (entry?.output?.continueMission === true && !SEMANTIC_SUCCESS.has(inner)) return 'unknown';
    return 'unknown';
  }

  if (outer == null && inner == null) return 'unknown';
  return 'unknown';
}

export function classifyToolOutcomeDetail(entry) {
  const category = classifyToolOutcome(entry);
  const outer = normalize(entry?.status);
  return Object.freeze({
    category,
    transportSuccess: TRANSPORT_SUCCESS.has(outer),
    semanticStatus: semanticStatus(entry),
    establishesSuccess: category === 'success'
  });
}
