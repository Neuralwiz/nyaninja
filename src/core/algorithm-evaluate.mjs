/**
 * Evaluate a declared algorithm against fixtures in an isolated evaluator.
 * Production chat supplies the existing repair-sandbox evaluator; local runs
 * use the Bubblewrap capability runner. One successful example is never
 * enough, and nothing is admitted or promoted.
 */
import { digestValue, fail, isRecord, sha256Text } from './capability-identity.mjs';
import { evaluateIsolatedCandidate } from './isolated-capability-runner.mjs';
import { createAlgorithmMethodRecord } from './algorithm-method-library.mjs';

export const ALGORITHM_EVALUATE_SCHEMA = 'nyaninja/algorithm-evaluate/v1';

const JS_RUNNER = [
  "import { readFileSync } from 'node:fs';",
  'const send = process.send.bind(process);',
  'const stringify = JSON.stringify;',
  "const input = JSON.parse(readFileSync(0, 'utf8'));",
  'let message;',
  'try {',
  "  const mod = await import('/workspace/candidate.mjs');",
  "  if (typeof mod.solve !== 'function') message = { kind: 'invalid' };",
  '  else {',
  '    const output = await mod.solve(input);',
  "    message = { kind: 'output', output: stringify(output === undefined ? null : output) };",
  '  }',
  '} catch (error) {',
  "  message = { kind: 'thrown', error: String(error?.name || 'Error') };",
  '}',
  'send(message);',
  'process.exit(0);',
  ''
].join('\n');

function harnessSource(fixtures) {
  return [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { spawn } from 'node:child_process';",
    "import { existsSync } from 'node:fs';",
    "import { dirname } from 'node:path';",
    'function run(input) {',
    '  return new Promise((resolve, reject) => {',
    "    const reads = ['/usr', '/lib', '/etc', '/proc', '/workspace/candidate.mjs', '/workspace/algorithm-js-runner.mjs', dirname(process.execPath)];",
    "    for (const extra of ['/lib64', '/usr/local', '/exec-daemon']) if (existsSync(extra)) reads.push(extra);",
    "    const child = spawn(process.execPath, ['--permission', ...reads.map(path => '--allow-fs-read=' + path), '/workspace/algorithm-js-runner.mjs'], {",
    "      stdio: ['pipe', 'ignore', 'pipe', 'ipc']",
    '    });',
    '    let last = null;',
    "    child.on('message', message => { last = message; });",
    '    child.stdin.end(JSON.stringify(input));',
    "    child.once('error', reject);",
    "    child.once('exit', code => {",
    "      if (code !== 0 || !last || typeof last !== 'object') reject(new Error('CANDIDATE_EXITED'));",
    '      else resolve(last);',
    '    });',
    '  });',
    '}',
    'const fixtures = ' + JSON.stringify(fixtures) + ';',
    'for (const fixture of fixtures) {',
    '  test(fixture.id, async () => {',
    '    const result = await run(fixture.input);',
    "    assert.notEqual(result.kind, 'invalid');",
    '    if (fixture.negative) {',
    "      const rejected = result.kind === 'thrown' || JSON.parse(result.output)?.rejected === true;",
    '      assert.equal(rejected, true);',
    '      return;',
    '    }',
    "    assert.equal(result.kind, 'output');",
    '    assert.deepEqual(JSON.parse(result.output), fixture.expected);',
    '  });',
    '}',
    ''
  ].join('\n');
}

const PYTHON_RUNNER = [
  'import ctypes, json, os, sys',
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
  'handled = (1 << 0) | (1 << 1) | (1 << 2) | (1 << 3) | (1 << 4) | (1 << 5) | (1 << 6) | (1 << 7) | (1 << 8) | (1 << 9) | (1 << 10) | (1 << 11) | (1 << 12)',
  'if abi >= 2:',
  '    handled |= (1 << 13)',
  'if abi >= 3:',
  '    handled |= (1 << 14)',
  'attr = RulesetAttr(handled)',
  'ruleset = libc.syscall(444, ctypes.byref(attr), ctypes.sizeof(attr), 0)',
  'if ruleset < 0:',
  '    sys.exit(78)',
  'read_exec = (1 << 0) | (1 << 2) | (1 << 3)',
  'for path in ("/usr", "/lib", "/lib64", "/etc", "/proc"):',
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
  'namespace = {}',
  'try:',
  '    exec(compile(source, "candidate.py", "exec"), namespace, namespace)',
  'except BaseException:',
  '    os.write(3, b\'{"kind":"invalid"}\\n\')',
  '    os._exit(0)',
  'solve = namespace.get("solve")',
  'case = json.loads(raw)',
  'if not callable(solve):',
  '    message = {"kind": "invalid"}',
  'else:',
  '    try:',
  '        output = solve(case["input"])',
  '        message = {"kind": "output", "output": json.dumps(output, sort_keys=True)}',
  '    except BaseException as error:',
  '        message = {"kind": "raised", "error": type(error).__name__}',
  'os.write(3, (json.dumps(message, sort_keys=True) + "\\n").encode())',
  'os._exit(0)',
  ''
].join('\n');

const PYTHON_BLOCKED = /(?:^|\n)\s*(?:import|from)\s+(?:os|sys|subprocess|socket|urllib|pathlib|shutil|ctypes|multiprocessing|importlib|builtins)\b|__import__|\bopen\s*\(|\beval\s*\(|\bexec\s*\(|\bcompile\s*\(/;

function pythonHarnessSource(fixtures) {
  return [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { spawn } from 'node:child_process';",
    'function run(input) {',
    '  return new Promise((resolve, reject) => {',
    "    const child = spawn('python3', ['-I', '/workspace/algorithm-python-runner.py'], {",
    "      stdio: ['pipe', 'ignore', 'pipe', 'pipe']",
    '    });',
    "    let output = '';",
    "    child.stdio[3].on('data', chunk => { output += chunk; });",
    '    child.stdin.end(JSON.stringify({ input }));',
    "    child.once('error', reject);",
    "    child.once('exit', code => {",
    '      const lines = output.trim().split("\\n").filter(Boolean);',
    '      if (code !== 0 || !lines.length) reject(new Error("CANDIDATE_EXITED"));',
    '      else resolve(JSON.parse(lines.at(-1)));',
    '    });',
    '  });',
    '}',
    'const fixtures = ' + JSON.stringify(fixtures) + ';',
    'for (const fixture of fixtures) {',
    '  test(fixture.id, async () => {',
    '    const result = await run(fixture.input);',
    "    assert.notEqual(result.kind, 'invalid');",
    '    if (fixture.negative) {',
    "      if (fixture.expect === 'rejected') {",
    "        assert.ok(result.kind === 'raised' || (result.kind === 'output' && JSON.parse(result.output)?.rejected === true));",
    '      } else {',
    "        assert.equal(result.kind, 'raised');",
    '      }',
    '      return;',
    '    }',
    "    assert.equal(result.kind, 'output');",
    '    assert.deepEqual(JSON.parse(result.output), fixture.expected);',
    '  });',
    '}',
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
    const negativeOutcome = negative && Object.hasOwn(fixture, 'expected')
      ? (isRecord(fixture.expected) && fixture.expected.rejected === true ? 'rejected'
        : fail('ALGORITHM_NEGATIVE_EXPECTATION_INVALID'))
      : null;
    const row = {
      id: field + '_' + fixture.id,
      input: fixture.input ?? null,
      ...(negative ? { negative: true, ...(negativeOutcome ? { expect: negativeOutcome } : {}) } : { expected: fixture.expected })
    };
    if (JSON.stringify(row).length > 4000) fail('ALGORITHM_FIXTURE_TOO_LARGE');
    return row;
  });
}

const ISOLATION_UNAVAILABLE = new Set([
  'CAPABILITY_ISOLATION_NOT_PROVEN', 'CAPABILITY_ISOLATION_UNPROVEN',
  'REPAIR_SANDBOX_BINDING_UNAVAILABLE', 'REPAIR_SANDBOX_BOUNDARY_NOT_PROVEN', 'REPAIR_SANDBOX_STAGE_FAILED'
]);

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
  criteria = null
} = {}) {
  if (typeof algorithmId !== 'string' || !/^[a-z][a-z0-9_]{1,63}$/.test(algorithmId)) fail('ALGORITHM_ID_INVALID');
  if (!['javascript', 'python'].includes(language)) fail('ALGORITHM_LANGUAGE_UNSUPPORTED');
  if (typeof source !== 'string' || source.length < 8 || source.length > 20_000) fail('ALGORITHM_SOURCE_INVALID');
  if (language === 'javascript' && !/\bexport\s+(async\s+)?function\s+solve\b|\bexport\s+\{\s*solve\s*\}/.test(source)) {
    fail('ALGORITHM_SOLVE_EXPORT_REQUIRED');
  }
  if (language === 'python') {
    if (!/^def\s+solve\s*\(/m.test(source)) fail('ALGORITHM_SOLVE_EXPORT_REQUIRED');
    if (PYTHON_BLOCKED.test(source)) fail('ALGORITHM_SOURCE_FORBIDDEN');
  }
  if (constructorId === evaluatorId) fail('CAPABILITY_VERIFICATION_NOT_INDEPENDENT');
  const acceptance = normalizeFixtures(fixtures, { min: 2, field: 'acceptance' });
  const holdouts = normalizeFixtures(holdout, { min: 1, field: 'holdout' });
  const negative = normalizeFixtures(negatives, { min: 1, field: 'negative' });
  const all = [...acceptance, ...holdouts, ...negative];
  if (new Set(all.map(item => item.id)).size !== all.length) fail('ALGORITHM_FIXTURE_DUPLICATE');
  if (new Set(all.map(item => digestValue(item.input))).size !== all.length) fail('ALGORITHM_FIXTURES_NOT_VARIED');

  const python = language === 'python';
  const candidateFiles = python
    ? [{ path: 'candidate.py', content: source }, { path: 'algorithm-python-runner.py', content: PYTHON_RUNNER }]
    : [{ path: 'candidate.mjs', content: source }, { path: 'algorithm-js-runner.mjs', content: JS_RUNNER }];
  const harness = python ? pythonHarnessSource : harnessSource;
  const acceptanceTests = [{ path: 'test/acceptance.test.mjs', content: harness([...acceptance, ...negative]) }];
  const holdoutTests = [{ path: 'holdout/holdout.test.mjs', content: harness(holdouts) }];

  const started = Date.now();
  const evaluation = await evaluateCandidate({
    candidateFiles, acceptanceTests, holdoutTests, constructorId, evaluatorId
  });
  const unavailable = evaluation?.status === 'not_run' || ISOLATION_UNAVAILABLE.has(evaluation?.reason);
  const status = unavailable ? 'not_run' : (evaluation?.status === 'passed' ? 'passed' : 'failed');
  let baselineComparison = null;
  if (baseline != null) {
    if (!isRecord(baseline) || typeof baseline.source !== 'string') fail('ALGORITHM_BASELINE_INVALID');
    const baselineResult = await evaluateDeclaredAlgorithm({
      algorithmId: baseline.algorithmId ?? (algorithmId + '_baseline').slice(0, 64),
      source: baseline.source,
      fixtures, holdout, negatives, constructorId, evaluatorId, evaluateCandidate,
      language: baseline.language ?? language
    });
    const candidateMs = Date.now() - started;
    const measurements = isRecord(criteria?.measurements) ? criteria.measurements : {};
    const regressions = Object.entries(measurements)
      .filter(([, pair]) => isRecord(pair) && Number.isFinite(pair.baseline) && Number.isFinite(pair.candidate))
      .filter(([, pair]) => (criteria?.direction?.[Object.keys(measurements).find(key => measurements[key] === pair)] === 'maximize'
        ? pair.candidate < pair.baseline
        : pair.candidate > pair.baseline))
      .map(([name]) => name);
    const outcome = baselineResult.status !== 'passed'
      ? (status === 'passed' ? 'candidate_passes_where_baseline_fails' : 'neither_passed')
      : status !== 'passed' ? 'candidate_failed'
        : regressions.length ? 'measured_regression' : 'no_measured_regression';
    baselineComparison = Object.freeze({
      baselineAlgorithmId: baselineResult.algorithmId,
      baselineSourceDigest: baselineResult.sourceDigest,
      baselineStatus: baselineResult.status,
      candidateDurationMs: candidateMs,
      baselineDurationMs: baselineResult.durationMs,
      runtimeIsNotCorrectness: true,
      measuredRegressions: Object.freeze(regressions),
      criteriaDeclared: Object.keys(measurements).length > 0,
      outcome
    });
  }
  return Object.freeze({
    schema: ALGORITHM_EVALUATE_SCHEMA,
    algorithmId,
    language,
    baselineComparison,
    sourceDigest: sha256Text(source),
    fixtureDigest: digestValue(all),
    status,
    reason: evaluation?.reason ?? (status === 'passed' ? 'DECLARED_FIXTURES_PASSED' : 'ALGORITHM_FIXTURES_FAILED'),
    acceptanceCount: acceptance.length,
    holdoutCount: holdouts.length,
    negativeCount: negative.length,
    durationMs: Date.now() - started,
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

export function createAlgorithmEvaluateTool({
  emit, evaluateCandidate = null, methodLibrary = null, environmentDigest = null
} = {}) {
  const fixture = {
    type: 'object',
    properties: { id: { type: 'string', minLength: 1, maxLength: 64 }, input: {}, expected: {} },
    required: ['id', 'input']
  };
  return {
    name: 'algorithm_evaluate',
    description: 'Run a JavaScript module or Python file exporting solve(input) against declared fixtures in the isolated Laboratory evaluator. Requires at least two distinct acceptance fixtures, one distinct holdout and one negative control that solve must reject. Fixtures are caller-declared, so a pass is not a verified general skill. Does not grant permission, admit or promote.',
    risk: 'read',
    version: '1.0.0',
    capabilities: ['mission.research'],
    effects: [],
    timeoutMs: 60_000,
    inputSchema: {
      type: 'object',
      properties: {
        algorithmId: { type: 'string', minLength: 2, maxLength: 64 },
        source: { type: 'string', minLength: 8, maxLength: 20000 },
        fixtures: { type: 'array', minItems: 2, maxItems: 12, items: fixture },
        holdout: { type: 'array', minItems: 1, maxItems: 12, items: fixture },
        negatives: { type: 'array', minItems: 1, maxItems: 12, items: fixture },
        language: { type: 'string', enum: ['javascript', 'python'] },
        baseline: {
          type: 'object',
          properties: { algorithmId: { type: 'string', maxLength: 64 }, source: { type: 'string', maxLength: 20000 }, language: { type: 'string', enum: ['javascript', 'python'] } },
          required: ['source'],
          additionalProperties: false
        },
        criteria: { type: 'object' },
        persistMethod: { type: 'boolean' },
        applicability: { type: 'array', maxItems: 12, items: { type: 'string', maxLength: 80 } }
      },
      required: ['algorithmId', 'source', 'fixtures', 'holdout', 'negatives'],
      additionalProperties: false
    },
    execute: async ({
      algorithmId, source, fixtures, holdout, negatives, language = 'javascript',
      baseline = null, criteria = null, persistMethod = false, applicability = []
    }) => {
      const result = await evaluateDeclaredAlgorithm({
        algorithmId, source, fixtures, holdout, negatives, language, baseline, criteria,
        evaluateCandidate: evaluateCandidate ?? (async () => ({ status: 'not_run', reason: 'REPAIR_SANDBOX_BINDING_UNAVAILABLE' }))
      });
      let storedMethod = null;
      if (persistMethod === true) {
        if (result.status !== 'passed' || !methodLibrary || typeof environmentDigest !== 'string') {
          storedMethod = { status: 'not_run', reason: result.status !== 'passed' ? 'ALGORITHM_NOT_PASSED' : 'ALGORITHM_METHOD_STORE_UNAVAILABLE' };
        } else {
          try {
            const record = await methodLibrary.remember(createAlgorithmMethodRecord({
              algorithmId, language, source, evaluation: result, environmentDigest,
              applicability, limitations: ['caller_declared_fixtures']
            }));
            storedMethod = { status: 'stored', identity: record.identity, grantsPermission: false };
          } catch (error) {
            storedMethod = { status: 'not_run', reason: String(error?.message ?? error).slice(0, 80) };
          }
        }
      }
      emit?.({
        type: 'algorithm.evaluate_observed',
        algorithmId: result.algorithmId,
        sourceDigest: result.sourceDigest,
        status: result.status,
        productionPromoted: false
      });
      return storedMethod ? { ...result, storedMethod } : result;
    }
  };
}

export function createAlgorithmMethodTool({ library, environmentDigest, language = null } = {}) {
  return {
    name: 'algorithm_method_reuse',
    description: 'List stored algorithm methods and check whether one may be reused. Reuse requires the same source digest, language and environment digest, and a method that has not been revoked. A reusable result is reference data and grants no permission. The caller must re-evaluate the method on the new task.',
    risk: 'read',
    version: '1.0.0',
    capabilities: ['mission.research'],
    effects: [],
    inputSchema: {
      type: 'object',
      properties: {
        identity: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        applicability: { type: 'string', maxLength: 80 }
      },
      additionalProperties: false
    },
    execute: async ({ identity = null, applicability = null } = {}) => {
      if (!library) return { status: 'not_run', reason: 'ALGORITHM_METHOD_STORE_UNAVAILABLE', methods: [] };
      await library.hydrate();
      const methods = library.list()
        .filter(item => !applicability || item.applicability.includes(applicability))
        .map(item => ({
          identity: item.identity,
          algorithmId: item.algorithmId,
          version: item.version,
          language: item.language,
          sourceDigest: item.sourceDigest,
          applicability: item.applicability,
          limitations: item.limitations,
          reuse: library.assess(item.identity, { source: item.source, environmentDigest, language })
        }));
      const selected = identity ? methods.find(item => item.identity === identity) ?? null : null;
      return {
        status: 'ok',
        methods,
        selected,
        source: selected?.reuse?.reusable === true ? library.list().find(item => item.identity === identity)?.source ?? null : null,
        grantsPermission: false
      };
    }
  };
}
