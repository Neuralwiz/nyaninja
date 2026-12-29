/**
 * Evaluate a declared algorithm against fixtures in an isolated evaluator.
 * Production chat supplies the existing repair-sandbox evaluator; local runs
 * use the Bubblewrap capability runner. One successful example is never
 * enough, and nothing is admitted or promoted.
 */
import { deriveEnvironmentDigest, digestValue, fail, isRecord, sha256Text } from './capability-identity.mjs';
import { evaluateIsolatedCandidate } from './isolated-capability-runner.mjs';
import { createAlgorithmMethodRecord, describeAlgorithmShape, matchesAlgorithmShape } from './algorithm-method-library.mjs';
import { LABORATORY_REPORT_MARKER, LABORATORY_REPORT_MAX_CHARS } from './candidate-verification-contract.mjs';

export const ALGORITHM_EVALUATE_SCHEMA = 'nyaninja/algorithm-evaluate/v1';

const JS_RUNNER = [
  "import { readFileSync, writeSync } from 'node:fs';",
  'const write = writeSync;',
  'const stringify = JSON.stringify;',
  'const exit = process.exit.bind(process);',
  "const input = JSON.parse(readFileSync(0, 'utf8'));",
  'let message;',
  'let mod = null;',
  "try { mod = await import('/workspace/candidate.mjs'); } catch { mod = null; }",
  "if (!mod || typeof mod.solve !== 'function') message = { kind: 'invalid' };",
  'else {',
  '  try {',
  '    const output = await mod.solve(input);',
  "    message = { kind: 'output', output: stringify(output === undefined ? null : output) };",
  '  } catch (error) {',
  "    message = { kind: 'thrown', error: String(error?.name || 'Error') };",
  '  }',
  '}',
  "write(3, '\\n' + stringify(message) + '\\n');",
  'exit(0);',
  ''
].join('\n');

export const ALGORITHM_PYTHON_RUNNER = [
  'import ctypes, json, os, resource, sys',
  'source = open("/workspace/candidate.py", "r", encoding="utf-8").read()',
  'raw = sys.stdin.read()',
  'libc = ctypes.CDLL(None, use_errno=True)',
  'libc.syscall.restype = ctypes.c_long',
  'abi = libc.syscall(444, None, 0, 1)',
  'if abi < 1:',
  '    sys.exit(78)',
  'class RulesetAttr(ctypes.Structure):',
  '    _fields_ = [("handled_access_fs", ctypes.c_uint64)]',
  'class PathBeneath(ctypes.Structure):',
  '    _fields_ = [("allowed_access", ctypes.c_uint64), ("parent_fd", ctypes.c_int32)]',
  'handled = (1 << 13) - 1',
  'if abi >= 2:',
  '    handled |= (1 << 13)',
  'if abi >= 3:',
  '    handled |= (1 << 14)',
  'attr = RulesetAttr(handled)',
  'ruleset = libc.syscall(444, ctypes.byref(attr), ctypes.sizeof(attr), 0)',
  'if ruleset < 0:',
  '    sys.exit(78)',
  'read_exec = (1 << 0) | (1 << 2) | (1 << 3)',
  'for path in ("/usr", "/lib", "/lib64", "/etc/alternatives"):',
  '    if not os.path.exists(path):',
  '        continue',
  '    parent = os.open(path, os.O_PATH | os.O_CLOEXEC)',
  '    beneath = PathBeneath(read_exec, parent)',
  '    added = libc.syscall(445, ruleset, 1, ctypes.byref(beneath), 0)',
  '    os.close(parent)',
  '    if added != 0:',
  '        sys.exit(78)',
  'if libc.prctl(38, 1, 0, 0, 0) != 0:',
  '    sys.exit(78)',
  'if libc.syscall(446, ruleset, 0) != 0:',
  '    sys.exit(78)',
  'os.close(ruleset)',
  'resource.setrlimit(resource.RLIMIT_NPROC, (0, 0))',
  'write, dumps, loads, leave = os.write, json.dumps, json.loads, os._exit',
  'def encode(value):',
  '    if hasattr(value, "tolist"):',
  '        return value.tolist()',
  '    raise TypeError("unserializable")',
  'def emit(message):',
  '    write(3, ("\\n" + dumps(message, sort_keys=True) + "\\n").encode())',
  '    leave(0)',
  'namespace = {"__name__": "candidate"}',
  'try:',
  '    exec(compile(source, "candidate.py", "exec"), namespace, namespace)',
  'except BaseException:',
  '    emit({"kind": "invalid"})',
  'solve = namespace.get("solve")',
  'case = loads(raw)',
  'if not callable(solve):',
  '    emit({"kind": "invalid"})',
  'try:',
  '    output = solve(case)',
  '    message = {"kind": "output", "output": dumps(output, sort_keys=True, default=encode, allow_nan=False)}',
  'except BaseException as error:',
  '    message = {"kind": "thrown", "error": type(error).__name__}',
  'emit(message)',
  ''
].join('\n');

const PYTHON_BLOCKED = /(?:^|\n)\s*(?:import|from)\s+(?:os|sys|subprocess|socket|urllib|pathlib|shutil|ctypes|multiprocessing|importlib|builtins)\b|__import__|\bopen\s*\(|\beval\s*\(|\bexec\s*\(|\bcompile\s*\(/;

const RUNNERS = Object.freeze({
  javascript: { candidate: 'candidate.mjs', runner: 'algorithm-js-runner.mjs', source: JS_RUNNER },
  python: { candidate: 'candidate.py', runner: 'algorithm-python-runner.py', source: ALGORITHM_PYTHON_RUNNER }
});

/** Bind stored methods to the evaluator harness that produced their evidence. */
export function algorithmEnvironmentDigest(isolation = 'repair_sandbox') {
  return deriveEnvironmentDigest({ isolation, genomeDigest: digestValue({ schema: ALGORITHM_EVALUATE_SCHEMA, runners: RUNNERS }) });
}

function harnessPrelude(language) {
  const launch = language === 'python'
    ? "spawn('python3', ['-I', '/workspace/algorithm-python-runner.py'], options)"
    : "spawn(process.execPath, ['--permission', '--frozen-intrinsics', '--max-old-space-size=256', '--allow-fs-read=/workspace/candidate.mjs', '--allow-fs-read=/workspace/algorithm-js-runner.mjs', '/workspace/algorithm-js-runner.mjs'], options)";
  return [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { spawn } from 'node:child_process';",
    "const options = { stdio: ['pipe', 'ignore', 'ignore', 'pipe'] };",
    'function run(input) {',
    '  return new Promise((resolve, reject) => {',
    '    const child = ' + launch + ';',
    "    let output = '';",
    "    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);",
    "    child.stdio[3].setEncoding('utf8');",
    "    child.stdio[3].on('data', chunk => { output += chunk; if (output.length > 262144) child.kill('SIGKILL'); });",
    "    child.stdin.on('error', () => {});",
    '    child.stdin.end(JSON.stringify(input));',
    "    child.once('error', error => { clearTimeout(timer); reject(error); });",
    "    child.once('close', code => {",
    '      clearTimeout(timer);',
    '      const lines = output.trim().split("\\n").filter(Boolean);',
    '      if (code !== 0 || !lines.length || output.length > 262144) return reject(new Error("CANDIDATE_EXITED"));',
    '      try { resolve(JSON.parse(lines.at(-1))); } catch (error) { reject(error); }',
    '    });',
    '  });',
    '}',
    'function report(value) {',
    '  const body = JSON.stringify(value);',
    "  assert.ok(body.length <= " + LABORATORY_REPORT_MAX_CHARS + ", 'ALGORITHM_REPORT_TOO_LARGE');",
    '  console.log(' + JSON.stringify(LABORATORY_REPORT_MARKER) + ' + body);',
    '}'
  ];
}

function harnessSource(fixtures, language, tolerance = 0) {
  return [
    ...harnessPrelude(language),
    'const tolerance = ' + JSON.stringify(tolerance) + ';',
    'function same(actual, expected) {',
    "  if (tolerance > 0 && typeof actual === 'number' && typeof expected === 'number') return Math.abs(actual - expected) <= tolerance;",
    "  if (tolerance > 0 && expected && typeof expected === 'object') {",
    "    if (!actual || typeof actual !== 'object' || Array.isArray(actual) !== Array.isArray(expected)) return false;",
    '    const keys = Object.keys(expected);',
    '    return keys.length === Object.keys(actual).length && keys.every(key => Object.hasOwn(actual, key) && same(actual[key], expected[key]));',
    '  }',
    '  try { assert.deepEqual(actual, expected); return true; } catch { return false; }',
    '}',
    'const fixtures = ' + JSON.stringify(fixtures) + ';',
    'for (const fixture of fixtures) {',
    '  test(fixture.id, async () => {',
    '    const result = await run(fixture.input);',
    "    assert.ok(result?.kind === 'output' || result?.kind === 'thrown');",
    '    if (fixture.negative) {',
    "      const rejected = result.kind === 'thrown' || JSON.parse(result.output)?.rejected === true;",
    '      assert.equal(rejected, true);',
    '      return;',
    '    }',
    "    assert.equal(result.kind, 'output');",
    '    assert.ok(same(JSON.parse(result.output), fixture.expected), fixture.id);',
    '  });',
    '}',
    ''
  ].join('\n');
}

function applyHarnessSource(inputs, language) {
  return [
    ...harnessPrelude(language),
    'const inputs = ' + JSON.stringify(inputs) + ';',
    "test('apply', async () => {",
    '  const outputs = [];',
    '  for (const input of inputs) {',
    '    const first = await run(input);',
    "    assert.equal(first?.kind, 'output');",
    '    const second = await run(input);',
    "    assert.equal(second?.output, first.output, 'ALGORITHM_OUTPUT_NOT_REPRODUCIBLE');",
    '    outputs.push(JSON.parse(first.output));',
    '  }',
    '  report({ outputs });',
    '});',
    ''
  ].join('\n');
}

function searchHarnessSource(search, language) {
  return [
    ...harnessPrelude(language),
    'const search = ' + JSON.stringify(search) + ';',
    'const holds = (metrics, rule) => {',
    '  const value = metrics?.[rule.metric];',
    '  if (!Number.isFinite(value)) return false;',
    "  return rule.op === 'lte' ? value <= rule.value : rule.op === 'gte' ? value >= rule.value : value === rule.value;",
    '};',
    'const better = (left, right) => search.objective.direction === "minimize" ? left < right : left > right;',
    'async function measure(parameters) {',
    '  try {',
    '    const result = await run({ ...search.context, ...parameters });',
    "    if (result?.kind !== 'output') return { parameters, feasible: false, reason: 'CANDIDATE_REJECTED' };",
    '    const metrics = JSON.parse(result.output);',
    '    const objective = metrics?.[search.objective.metric];',
    '    const violated = search.invariants.filter(rule => !holds(metrics, rule)).map(rule => rule.metric);',
    "    if (!Number.isFinite(objective)) return { parameters, feasible: false, reason: 'OBJECTIVE_UNMEASURED' };",
    '    const kept = Object.fromEntries([search.objective.metric, ...search.invariants.map(rule => rule.metric)].map(key => [key, Number.isFinite(metrics[key]) ? metrics[key] : null]));',
    "    return { parameters, metrics: kept, feasible: violated.length === 0, reason: violated.length ? 'INVARIANT_VIOLATED:' + violated.join(',') : null };",
    "  } catch { return { parameters, feasible: false, reason: 'CANDIDATE_EXITED' }; }",
    '}',
    "test('search', async () => {",
    '  const baseline = await measure(search.baseline);',
    '  const tried = [];',
    '  let best = baseline.feasible ? baseline : null;',
    '  for (let start = 0; start < search.samples.length; start += 4) {',
    '    tried.push(...await Promise.all(search.samples.slice(start, start + 4).map(measure)));',
    '  }',
    '  for (const row of tried) {',
    '    if (row.feasible && (!best || better(row.metrics[search.objective.metric], best.metrics[search.objective.metric]))) best = row;',
    '  }',
    '  let replayed = false;',
    '  if (best) {',
    '    const again = await measure(best.parameters);',
    '    replayed = again.feasible && JSON.stringify(again.metrics) === JSON.stringify(best.metrics);',
    '  }',
    '  report({ baseline, evaluated: tried.length, rejected: tried.filter(row => !row.feasible).slice(0, 8).map(row => ({ parameters: row.parameters, reason: row.reason })), best: replayed ? best : null, replayed });',
    '});',
    ''
  ].join('\n');
}

function normalizeFixtures(fixtures, { min, field }) {
  if (!Array.isArray(fixtures) || fixtures.length < min || fixtures.length > 12) fail('ALGORITHM_FIXTURES_INVALID:' + field);
  return fixtures.map(fixture => {
    if (!isRecord(fixture) || typeof fixture.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(fixture.id)) {
      fail('ALGORITHM_FIXTURE_INVALID');
    }
    const negative = field === 'negative';
    if (!negative && !Object.hasOwn(fixture, 'expected')) fail('ALGORITHM_FIXTURE_EXPECTED_REQUIRED');
    const row = {
      id: field + '_' + fixture.id,
      input: fixture.input ?? null,
      ...(negative ? { negative: true } : { expected: fixture.expected })
    };
    if (JSON.stringify(row).length > 4000) fail('ALGORITHM_FIXTURE_TOO_LARGE');
    return row;
  });
}

const ISOLATION_UNAVAILABLE = new Set([
  'CAPABILITY_ISOLATION_NOT_PROVEN', 'CAPABILITY_ISOLATION_UNPROVEN',
  'REPAIR_SANDBOX_BINDING_UNAVAILABLE', 'REPAIR_SANDBOX_BOUNDARY_NOT_PROVEN', 'REPAIR_SANDBOX_STAGE_FAILED'
]);

function validateCandidate(algorithmId, language, source) {
  if (typeof algorithmId !== 'string' || !/^[a-z][a-z0-9_]{1,63}$/.test(algorithmId)) fail('ALGORITHM_ID_INVALID');
  if (!Object.hasOwn(RUNNERS, language)) fail('ALGORITHM_LANGUAGE_UNSUPPORTED');
  if (typeof source !== 'string' || source.length < 8 || source.length > 20_000) fail('ALGORITHM_SOURCE_INVALID');
  if (language === 'javascript' && !/\bexport\s+(async\s+)?function\s+solve\b|\bexport\s+\{\s*solve\s*\}/.test(source)) {
    fail('ALGORITHM_SOLVE_EXPORT_REQUIRED');
  }
  if (language === 'python') {
    if (!/^def\s+solve\s*\(/m.test(source)) fail('ALGORITHM_SOLVE_EXPORT_REQUIRED');
    if (PYTHON_BLOCKED.test(source)) fail('ALGORITHM_SOURCE_FORBIDDEN');
  }
  const runner = RUNNERS[language];
  return [{ path: runner.candidate, content: source }, { path: runner.runner, content: runner.source }];
}

function evaluationStatus(evaluation) {
  if (evaluation?.status === 'not_run' || ISOLATION_UNAVAILABLE.has(evaluation?.reason)) return 'not_run';
  return evaluation?.status === 'passed' ? 'passed' : 'failed';
}

export async function evaluateDeclaredAlgorithm({
  algorithmId,
  source,
  fixtures,
  holdout = [],
  negatives = [],
  constructorId = 'operator',
  evaluatorId = 'isolated-algorithm-evaluator',
  evaluateCandidate = evaluateIsolatedCandidate,
  language = 'javascript',
  baseline = null,
  tolerance = 0
} = {}) {
  const candidateFiles = validateCandidate(algorithmId, language, source);
  if (!Number.isFinite(tolerance) || tolerance < 0) fail('ALGORITHM_TOLERANCE_INVALID');
  if (constructorId === evaluatorId) fail('CAPABILITY_VERIFICATION_NOT_INDEPENDENT');
  if (baseline != null && (!isRecord(baseline) || typeof baseline.source !== 'string')) fail('ALGORITHM_BASELINE_INVALID');
  const acceptance = normalizeFixtures(fixtures, { min: 2, field: 'acceptance' });
  const holdouts = normalizeFixtures(holdout, { min: 1, field: 'holdout' });
  const negative = normalizeFixtures(negatives, { min: 1, field: 'negative' });
  const all = [...acceptance, ...holdouts, ...negative];
  if (new Set(all.map(item => item.id)).size !== all.length) fail('ALGORITHM_FIXTURE_DUPLICATE');
  if (new Set(all.map(item => digestValue(item.input))).size !== all.length) fail('ALGORITHM_FIXTURES_NOT_VARIED');

  const acceptanceTests = [{ path: 'test/acceptance.test.mjs', content: harnessSource([...acceptance, ...negative], language, tolerance) }];
  const holdoutTests = [{ path: 'holdout/holdout.test.mjs', content: harnessSource(holdouts, language, tolerance) }];

  const started = Date.now();
  const evaluation = await evaluateCandidate({
    candidateFiles, acceptanceTests, holdoutTests, constructorId, evaluatorId
  });
  const status = evaluationStatus(evaluation);
  const durationMs = Date.now() - started;
  let baselineComparison = null;
  if (baseline != null && status !== 'not_run') {
    const baselineResult = await evaluateDeclaredAlgorithm({
      algorithmId: baseline.algorithmId ?? (algorithmId.slice(0, 55) + '_baseline'),
      source: baseline.source,
      fixtures, holdout, negatives, constructorId, evaluatorId, evaluateCandidate, tolerance,
      language: baseline.language ?? language
    });
    const outcome = baselineResult.status === 'not_run' ? 'not_run'
      : status === 'passed'
        ? (baselineResult.status === 'passed' ? 'both_passed' : 'candidate_passes_where_baseline_fails')
        : (baselineResult.status === 'passed' ? 'candidate_failed' : 'neither_passed');
    baselineComparison = Object.freeze({
      baselineAlgorithmId: baselineResult.algorithmId,
      baselineSourceDigest: baselineResult.sourceDigest,
      baselineStatus: baselineResult.status,
      baselineLogsDigest: baselineResult.logsDigest,
      candidateDurationMs: durationMs,
      baselineDurationMs: baselineResult.durationMs,
      runtimeIsNotCorrectness: true,
      outcome
    });
  }
  const positive = [...acceptance, ...holdouts];
  return Object.freeze({
    schema: ALGORITHM_EVALUATE_SCHEMA,
    algorithmId,
    language,
    baselineComparison,
    sourceDigest: sha256Text(source),
    fixtureDigest: digestValue(tolerance > 0 ? { fixtures: all, tolerance } : all),
    contract: Object.freeze({
      input: describeAlgorithmShape(positive.map(item => item.input)),
      output: describeAlgorithmShape(positive.map(item => item.expected))
    }),
    tolerance,
    status,
    reason: evaluation?.reason ?? (status === 'passed' ? 'DECLARED_FIXTURES_PASSED' : 'ALGORITHM_FIXTURES_FAILED'),
    acceptanceCount: acceptance.length,
    holdoutCount: holdouts.length,
    negativeCount: negative.length,
    durationMs,
    isolation: evaluation?.isolation?.isolation ?? (evaluation?.contractDigest ? { enforced: true, engine: 'repair_sandbox' } : null),
    contractDigest: evaluation?.contractDigest ?? null,
    logsDigest: evaluation?.logsDigest ?? null,
    constructorId,
    evaluatorId: evaluation?.evaluatorId ?? evaluatorId,
    fixtureOrigin: 'caller_declared',
    generalSkillVerified: false,
    grantsPermission: false,
    productionPromoted: false,
    admission: 'not_requested'
  });
}

async function runReportedHarness({ algorithmId, language, source, harness, evaluateCandidate }) {
  const candidateFiles = validateCandidate(algorithmId, language, source);
  const evaluation = await evaluateCandidate({
    candidateFiles,
    acceptanceTests: [{ path: 'test/report.test.mjs', content: harness }],
    holdoutTests: [],
    constructorId: 'operator',
    evaluatorId: 'isolated-algorithm-evaluator'
  });
  const status = evaluationStatus(evaluation);
  const report = status === 'passed' && isRecord(evaluation?.report) ? evaluation.report : null;
  return {
    status: status === 'passed' && !report ? 'failed' : status,
    reason: evaluation?.reason ?? (status === 'passed' && !report ? 'ALGORITHM_REPORT_MISSING' : null),
    report,
    logsDigest: evaluation?.logsDigest ?? null,
    contractDigest: evaluation?.contractDigest ?? null
  };
}

/** Run an algorithm on new inputs and return reproducible outputs. */
export async function applyAlgorithm({ algorithmId, language = 'javascript', source, inputs, evaluateCandidate = evaluateIsolatedCandidate }) {
  if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 8 || JSON.stringify(inputs).length > 8000) fail('ALGORITHM_INPUTS_INVALID');
  const ran = await runReportedHarness({ algorithmId, language, source, harness: applyHarnessSource(inputs, language), evaluateCandidate });
  const outputs = Array.isArray(ran.report?.outputs) && ran.report.outputs.length === inputs.length ? ran.report.outputs : null;
  return Object.freeze({
    status: ran.status === 'passed' && !outputs ? 'failed' : ran.status,
    reason: ran.reason ?? (outputs ? null : 'ALGORITHM_APPLY_FAILED'),
    outputs,
    sourceDigest: sha256Text(source),
    inputDigest: digestValue(inputs),
    outputDigest: outputs ? digestValue(outputs) : null,
    logsDigest: ran.logsDigest,
    contractDigest: ran.contractDigest
  });
}

function normalizeSearch(search) {
  if (!isRecord(search) || !isRecord(search.baseline) || !Array.isArray(search.parameters) ||
      search.parameters.length < 1 || search.parameters.length > 6) fail('ALGORITHM_SEARCH_INVALID');
  const metric = value => typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,47}$/.test(value);
  if (!metric(search.objective?.metric) || !['minimize', 'maximize'].includes(search.objective?.direction)) fail('ALGORITHM_SEARCH_OBJECTIVE_INVALID');
  const invariants = Array.isArray(search.invariants) ? search.invariants : [];
  if (invariants.length > 8 || invariants.some(rule => !metric(rule?.metric) || !['lte', 'gte', 'eq'].includes(rule.op) || !Number.isFinite(rule.value))) {
    fail('ALGORITHM_SEARCH_INVARIANT_INVALID');
  }
  const budget = search.budget ?? 12;
  if (!Number.isInteger(budget) || budget < 2 || budget > 24) fail('ALGORITHM_SEARCH_BUDGET_INVALID');
  const names = search.parameters.map(item => item?.name);
  if (new Set(names).size !== names.length) fail('ALGORITHM_SEARCH_PARAMETER_INVALID');
  for (const item of search.parameters) {
    if (!metric(item?.name) || !Number.isFinite(item.min) || !Number.isFinite(item.max) || item.min >= item.max ||
        !Number.isFinite(search.baseline[item.name]) || search.baseline[item.name] < item.min || search.baseline[item.name] > item.max) {
      fail('ALGORITHM_SEARCH_PARAMETER_INVALID');
    }
  }
  const context = isRecord(search.context) ? search.context : {};
  if (JSON.stringify(context).length > 4000) fail('ALGORITHM_SEARCH_CONTEXT_TOO_LARGE');
  // Deterministic Halton sampling so the same search replays identically.
  const primes = [2, 3, 5, 7, 11, 13];
  const halton = (index, base) => {
    let fraction = 1;
    let value = 0;
    for (let i = index; i > 0; i = Math.floor(i / base)) { fraction /= base; value += fraction * (i % base); }
    return value;
  };
  const samples = Array.from({ length: budget }, (_, sample) => Object.fromEntries(search.parameters.map((item, axis) => {
    const raw = item.min + (item.max - item.min) * halton(sample + 1, primes[axis]);
    return [item.name, item.integer === true ? Math.round(raw) : Number(raw.toPrecision(6))];
  })));
  return {
    context,
    baseline: Object.fromEntries(names.map(name => [name, search.baseline[name]])),
    objective: { metric: search.objective.metric, direction: search.objective.direction },
    invariants: invariants.map(({ metric: name, op, value }) => ({ metric: name, op, value })),
    samples
  };
}

/** Search a bounded parameter space in one isolated run against task-specific criteria. */
export async function searchAlgorithmParameters({ algorithmId, language = 'javascript', source, search, evaluateCandidate = evaluateIsolatedCandidate }) {
  const normalized = normalizeSearch(search);
  const ran = await runReportedHarness({ algorithmId, language, source, harness: searchHarnessSource(normalized, language), evaluateCandidate });
  const report = ran.report;
  const key = normalized.objective.metric;
  const improved = Boolean(report?.best && report.replayed === true &&
    (!report.baseline?.feasible || (normalized.objective.direction === 'minimize'
      ? report.best.metrics[key] < report.baseline.metrics[key]
      : report.best.metrics[key] > report.baseline.metrics[key])));
  return Object.freeze({
    schema: 'nyaninja/algorithm-parameter-search/v1',
    status: ran.status,
    reason: ran.reason ?? (ran.status === 'passed' ? null : 'ALGORITHM_SEARCH_FAILED'),
    searchDigest: digestValue(normalized),
    objective: normalized.objective,
    invariants: normalized.invariants,
    baseline: report?.baseline ?? null,
    selected: improved ? report.best : (report?.baseline?.feasible ? report.baseline : null),
    outcome: !report ? 'not_measured' : improved ? 'improved' : report.best ? 'baseline_retained' : 'no_feasible_candidate',
    evaluated: report?.evaluated ?? 0,
    rejected: report?.rejected ?? [],
    replayed: report?.replayed === true,
    logsDigest: ran.logsDigest,
    visualQuality: 'not_run',
    modelCalls: 0
  });
}

const FIXTURE_SCHEMA = {
  type: 'object',
  properties: { id: { type: 'string', minLength: 1, maxLength: 64 }, input: {}, expected: {} },
  required: ['id', 'input']
};
const FIXTURE_PROPERTIES = {
  fixtures: { type: 'array', minItems: 2, maxItems: 12, items: FIXTURE_SCHEMA },
  holdout: { type: 'array', minItems: 1, maxItems: 12, items: FIXTURE_SCHEMA },
  negatives: { type: 'array', minItems: 1, maxItems: 12, items: FIXTURE_SCHEMA }
};
const CANDIDATE_SCHEMA = {
  type: 'object',
  properties: { algorithmId: { type: 'string', maxLength: 64 }, source: { type: 'string', maxLength: 20000 }, language: { type: 'string', enum: ['javascript', 'python'] } },
  required: ['source'],
  additionalProperties: false
};
const unboundEvaluator = async () => ({ status: 'not_run', reason: 'REPAIR_SANDBOX_BINDING_UNAVAILABLE' });

export function createAlgorithmEvaluateTool({
  emit, evaluateCandidate = null, methodLibrary = null, environmentDigest = null
} = {}) {
  const evaluator = evaluateCandidate ?? unboundEvaluator;
  return {
    name: 'algorithm_evaluate',
    description: 'Run a JavaScript module or Python file exporting solve(input) against declared fixtures in the isolated Laboratory evaluator. Requires at least two distinct acceptance fixtures, one distinct holdout and one negative control that solve must reject. Optional alternatives are evaluated on the same fixtures and the first passing candidate is selected. Optional search samples a parameter space in one isolated run, keeps only candidates that satisfy every invariant, and replays the winner; a better measurement is not visual quality. Fixtures are caller-declared, so a pass is not a verified general skill. Does not grant permission, admit or promote.',
    risk: 'read',
    version: '1.1.0',
    capabilities: ['mission.research'],
    effects: [],
    timeoutMs: 120_000,
    inputSchema: {
      type: 'object',
      properties: {
        algorithmId: { type: 'string', minLength: 2, maxLength: 64 },
        source: { type: 'string', minLength: 8, maxLength: 20000 },
        ...FIXTURE_PROPERTIES,
        language: { type: 'string', enum: ['javascript', 'python'] },
        tolerance: { type: 'number', minimum: 0 },
        baseline: CANDIDATE_SCHEMA,
        alternatives: { type: 'array', maxItems: 3, items: CANDIDATE_SCHEMA },
        search: {
          type: 'object',
          properties: {
            context: { type: 'object' },
            baseline: { type: 'object' },
            parameters: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'object', properties: { name: { type: 'string' }, min: { type: 'number' }, max: { type: 'number' }, integer: { type: 'boolean' } }, required: ['name', 'min', 'max'], additionalProperties: false } },
            objective: { type: 'object', properties: { metric: { type: 'string' }, direction: { type: 'string', enum: ['minimize', 'maximize'] } }, required: ['metric', 'direction'], additionalProperties: false },
            invariants: { type: 'array', maxItems: 8, items: { type: 'object', properties: { metric: { type: 'string' }, op: { type: 'string', enum: ['lte', 'gte', 'eq'] }, value: { type: 'number' } }, required: ['metric', 'op', 'value'], additionalProperties: false } },
            budget: { type: 'integer', minimum: 2, maximum: 24 }
          },
          required: ['baseline', 'parameters', 'objective'],
          additionalProperties: false
        },
        persistMethod: { type: 'boolean' },
        applicability: { type: 'array', maxItems: 12, items: { type: 'string', maxLength: 80 } },
        limitations: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 120 } }
      },
      required: ['algorithmId', 'source', 'fixtures', 'holdout', 'negatives'],
      additionalProperties: false
    },
    execute: async ({
      algorithmId, source, fixtures, holdout, negatives, language = 'javascript', tolerance = 0,
      baseline = null, alternatives = [], search = null, persistMethod = false, applicability = [], limitations = []
    }) => {
      const suite = { fixtures, holdout, negatives, tolerance, evaluateCandidate: evaluator };
      const candidates = [{ algorithmId, source, language }, ...alternatives.map((item, index) => ({
        algorithmId: item.algorithmId ?? (algorithmId.slice(0, 56) + '_alt' + (index + 1)),
        source: item.source, language: item.language ?? language
      }))];
      const attempts = [];
      let chosen = null;
      for (const candidate of candidates) {
        let evaluation;
        try {
          evaluation = await evaluateDeclaredAlgorithm({ ...suite, ...candidate, baseline: chosen ? null : baseline });
        } catch (error) {
          if (!attempts.length) throw error;
          attempts.push({ algorithmId: candidate.algorithmId, status: 'rejected', reason: String(error?.message ?? error).slice(0, 80) });
          continue;
        }
        attempts.push({ algorithmId: candidate.algorithmId, status: evaluation.status, reason: evaluation.reason, sourceDigest: evaluation.sourceDigest, durationMs: evaluation.durationMs });
        if (!chosen || (chosen.result.status !== 'passed' && evaluation.status === 'passed')) chosen = { candidate, result: evaluation };
        if (evaluation.status !== 'failed') break;
      }
      const { candidate, result } = chosen;
      let storedMethod = null;
      if (persistMethod === true) {
        if (result.status !== 'passed' || !methodLibrary || typeof environmentDigest !== 'string') {
          storedMethod = { status: 'not_run', reason: result.status !== 'passed' ? 'ALGORITHM_NOT_PASSED' : 'ALGORITHM_METHOD_STORE_UNAVAILABLE' };
        } else {
          try {
            await methodLibrary.hydrate();
            const record = await methodLibrary.remember(createAlgorithmMethodRecord({
              ...candidate, version: methodLibrary.nextVersion(candidate.algorithmId), evaluation: result, environmentDigest,
              applicability, limitations: ['caller_declared_fixtures', ...limitations]
            }));
            storedMethod = { status: 'stored', identity: record.identity, version: record.version, grantsPermission: false };
          } catch (error) {
            storedMethod = { status: 'not_run', reason: String(error?.message ?? error).slice(0, 80) };
          }
        }
      }
      const searched = search == null ? null : result.status === 'passed'
        ? await searchAlgorithmParameters({ ...candidate, search, evaluateCandidate: evaluator })
        : { status: 'not_run', reason: 'ALGORITHM_NOT_PASSED' };
      emit?.({
        type: 'algorithm.evaluate_observed',
        algorithmId: result.algorithmId,
        sourceDigest: result.sourceDigest,
        status: result.status,
        productionPromoted: false
      });
      return {
        ...result,
        ...(candidates.length > 1 ? { attempts } : {}),
        ...(storedMethod ? { storedMethod } : {}),
        ...(searched ? { search: searched } : {})
      };
    }
  };
}

export function createAlgorithmMethodTool({ library, environmentDigest, evaluateCandidate = null, emit = null, onVerified = null } = {}) {
  const evaluator = evaluateCandidate ?? unboundEvaluator;
  return {
    name: 'algorithm_method_reuse',
    description: 'Discover, re-verify, apply or revoke stored algorithm methods. discover lists methods and why each is or is not reusable. reuse re-evaluates one method on new fixtures for the current task and only then applies it to inputs. Revoked, superseded, stale, tampered, incompatible or environment-mismatched methods are refused. Grants no permission.',
    risk: 'read',
    version: '1.1.0',
    capabilities: ['mission.research'],
    effects: [],
    timeoutMs: 120_000,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['discover', 'reuse', 'revoke'] },
        identity: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        applicability: { type: 'string', maxLength: 80 },
        language: { type: 'string', enum: ['javascript', 'python'] },
        ...FIXTURE_PROPERTIES,
        inputs: { type: 'array', minItems: 1, maxItems: 8, items: {} },
        reason: { type: 'string', maxLength: 80 }
      },
      additionalProperties: false
    },
    execute: async ({
      action = 'discover', identity = null, applicability = null, language = null,
      fixtures, holdout, negatives, inputs = null, reason = 'revoked'
    } = {}) => {
      if (!library) return { status: 'not_run', reason: 'ALGORITHM_METHOD_STORE_UNAVAILABLE', methods: [] };
      await library.hydrate();
      const probe = inputs?.[0] ?? fixtures?.[0]?.input;
      const assess = item => library.assess(item.identity, {
        source: item.source, environmentDigest, language, applicability,
        ...(probe !== undefined ? { input: probe } : {})
      });
      const methods = library.list().map(item => ({
        identity: item.identity,
        algorithmId: item.algorithmId,
        version: item.version,
        language: item.language,
        sourceDigest: item.sourceDigest,
        contract: item.contract,
        dependencies: item.dependencies,
        resourceLimits: item.resourceLimits,
        applicability: item.applicability,
        limitations: item.limitations,
        reuse: assess(item)
      })).sort((left, right) => Number(right.reuse.reusable) - Number(left.reuse.reusable));
      if (action === 'discover') {
        const selected = identity ? methods.find(item => item.identity === identity) ?? null : null;
        return { status: 'ok', methods: methods.slice(0, 12), selected, grantsPermission: false };
      }
      if (action === 'revoke') {
        if (!identity || !library.get(identity)) return { status: 'failed', reason: 'ALGORITHM_METHOD_MISSING' };
        return library.revoke(identity, reason);
      }
      const target = identity ?? methods.find(item => item.reuse.reusable)?.identity ?? null;
      const method = target ? library.get(target) : null;
      if (!method) return { status: 'refused', reason: 'ALGORITHM_METHOD_MISSING', methods: methods.slice(0, 12), grantsPermission: false };
      const eligibility = assess(method);
      if (!eligibility.reusable) return { status: 'refused', reason: eligibility.reason, identity: method.identity, grantsPermission: false };
      const candidate = { algorithmId: method.algorithmId, language: method.language, source: method.source };
      const verification = await evaluateDeclaredAlgorithm({
        ...candidate, fixtures, holdout, negatives, tolerance: method.tolerance ?? 0, evaluateCandidate: evaluator
      });
      if (verification.fixtureDigest === method.fixtureDigest) {
        return { status: 'refused', reason: 'ALGORITHM_REUSE_NEEDS_NEW_FIXTURES', identity: method.identity, grantsPermission: false };
      }
      if (verification.status !== 'passed') {
        return { status: verification.status, reason: 'ALGORITHM_REUSE_NOT_VERIFIED', identity: method.identity, verification, grantsPermission: false };
      }
      let applied = null;
      if (inputs) {
        if (inputs.some(input => !matchesAlgorithmShape(method.contract?.input, input))) {
          return { status: 'refused', reason: 'ALGORITHM_CONTRACT_MISMATCH', identity: method.identity, grantsPermission: false };
        }
        applied = await applyAlgorithm({ ...candidate, inputs, evaluateCandidate: evaluator });
        if (applied.status !== 'passed') return { status: applied.status, reason: applied.reason, identity: method.identity, verification, applied, grantsPermission: false };
        if (applied.outputs.some(output => !matchesAlgorithmShape(method.contract?.output, output))) {
          return { status: 'failed', reason: 'ALGORITHM_OUTPUT_CONTRACT_MISMATCH', identity: method.identity, verification, grantsPermission: false };
        }
      }
      onVerified?.(method);
      emit?.({ type: 'algorithm.method_reused', algorithmId: method.algorithmId, identity: method.identity, status: 'passed' });
      return {
        status: 'passed',
        identity: method.identity,
        algorithmId: method.algorithmId,
        version: method.version,
        language: method.language,
        source: method.source,
        verification,
        applied,
        grantsPermission: false
      };
    }
  };
}
