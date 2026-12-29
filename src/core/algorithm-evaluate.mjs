/**
 * Evaluate a declared algorithm against fixtures in an isolated evaluator.
 * Production chat supplies the existing repair-sandbox evaluator; local runs
 * use the Bubblewrap capability runner. One successful example is never
 * enough, and nothing is admitted or promoted.
 */
import { deriveEnvironmentDigest, digestValue, fail, isRecord, sha256Text } from './capability-identity.mjs';
import { evaluateIsolatedCandidate } from './isolated-capability-runner.mjs';
import { algorithmUsageRank, createAlgorithmMethodRecord, describeAlgorithmShape, matchesAlgorithmShape } from './algorithm-method-library.mjs';
import { composeAlgorithmMethods, verifyAlgorithmComposition } from './algorithm-composition.mjs';
import { LABORATORY_REPORT_MARKER, LABORATORY_REPORT_MAX_CHARS } from './candidate-verification-contract.mjs';

export const ALGORITHM_EVALUATE_SCHEMA = 'nyaninja/algorithm-evaluate/v1';

export function measureHoldoutDiversity(holdout = []) {
  const rows = Array.isArray(holdout) ? holdout : [];
  const inputs = new Set(rows.map(item => digestValue(item?.input ?? null)));
  const keys = new Set(rows.flatMap(item => item?.input && typeof item.input === 'object' && !Array.isArray(item.input)
    ? Object.keys(item.input)
    : []));
  const shapes = new Set(rows.map(item => digestValue({
    keys: item?.input && typeof item.input === 'object' && !Array.isArray(item.input) ? Object.keys(item.input).sort() : [],
    types: item?.input && typeof item.input === 'object' && !Array.isArray(item.input)
      ? Object.fromEntries(Object.entries(item.input).map(([key, value]) => [key, Array.isArray(value) ? 'array' : typeof value]))
      : typeof item?.input
  })));
  return Object.freeze({
    count: rows.length,
    distinctInputs: inputs.size,
    distinctKeys: keys.size,
    distinctShapes: shapes.size,
    varied: rows.length >= 2 && inputs.size >= 2 && (keys.size >= 2 || shapes.size >= 2)
  });
}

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

export const ALGORITHM_PYTHON_PRELOAD = Object.freeze([
  'math', 'cmath', 'json', 'statistics', 'decimal', 'fractions', 'itertools', 'functools',
  'collections', 'collections.abc', 'heapq', 'bisect', 'array', 're', 'copy', 'numbers',
  'operator', 'typing', 'dataclasses', 'enum', 'string', 'hashlib', 'random', 'struct', 'io', 'numpy'
]);

export const ALGORITHM_PYTHON_CONFINEMENT = [
  'def apply_landlock(libc, abi):',
  '    class RulesetAttr(ctypes.Structure):',
  '        _fields_ = [("handled_access_fs", ctypes.c_uint64)]',
  '    class PathBeneath(ctypes.Structure):',
  '        _fields_ = [("allowed_access", ctypes.c_uint64), ("parent_fd", ctypes.c_int32)]',
  '    handled = (1 << 13) - 1',
  '    if abi >= 2:',
  '        handled |= (1 << 13)',
  '    if abi >= 3:',
  '        handled |= (1 << 14)',
  '    attr = RulesetAttr(handled)',
  '    ruleset = libc.syscall(444, ctypes.byref(attr), ctypes.sizeof(attr), 0)',
  '    if ruleset < 0:',
  '        return False',
  '    read_exec = (1 << 0) | (1 << 2) | (1 << 3)',
  '    for path in ("/usr", "/lib", "/lib64", "/etc/alternatives"):',
  '        if not os.path.exists(path):',
  '            continue',
  '        parent = os.open(path, os.O_PATH | os.O_CLOEXEC)',
  '        beneath = PathBeneath(read_exec, parent)',
  '        added = libc.syscall(445, ruleset, 1, ctypes.byref(beneath), 0)',
  '        os.close(parent)',
  '        if added != 0:',
  '            os.close(ruleset)',
  '            return False',
  '    if libc.prctl(38, 1, 0, 0, 0) != 0:',
  '        os.close(ruleset)',
  '        return False',
  '    if libc.syscall(446, ruleset, 0) != 0:',
  '        os.close(ruleset)',
  '        return False',
  '    os.close(ruleset)',
  '    return True',
  'def apply_seccomp_open_deny(libc):',
  '    if os.uname().machine not in ("x86_64", "amd64"):',
  '        return False',
  '    for name in ' + JSON.stringify(ALGORITHM_PYTHON_PRELOAD) + ':',
  '        try:',
  '            __import__(name)',
  '        except Exception:',
  '            pass',
  '    class SockFilter(ctypes.Structure):',
  '        _fields_ = [("code", ctypes.c_ushort), ("jt", ctypes.c_ubyte), ("jf", ctypes.c_ubyte), ("k", ctypes.c_uint)]',
  '    class SockFprog(ctypes.Structure):',
  '        _fields_ = [("len", ctypes.c_ushort), ("filter", ctypes.POINTER(SockFilter))]',
  '    denied = (2, 85, 257, 437)',
  '    filters = [SockFilter(0x20, 0, 0, 4), SockFilter(0x15, 1, 0, 0xC000003E), SockFilter(0x06, 0, 0, 0x80000000), SockFilter(0x20, 0, 0, 0)]',
  '    count = len(denied)',
  '    for index, number in enumerate(denied):',
  '        current = 4 + index',
  '        errno_index = 4 + count + 1',
  '        filters.append(SockFilter(0x15, errno_index - current - 1, 0, number))',
  '    filters.append(SockFilter(0x06, 0, 0, 0x7FFF0000))',
  '    filters.append(SockFilter(0x06, 0, 0, 0x00050001))',
  '    array = (SockFilter * len(filters))(*filters)',
  '    program = SockFprog(len(filters), array)',
  '    if libc.prctl(38, 1, 0, 0, 0) != 0:',
  '        return False',
  '    return libc.prctl(22, 2, ctypes.byref(program)) == 0',
  'def apply_python_confinement(libc):',
  '    abi = libc.syscall(444, None, 0, 1)',
  '    if abi >= 1 and apply_landlock(libc, abi):',
  '        return "landlock"',
  '    if apply_seccomp_open_deny(libc):',
  '        return "seccomp-open-deny"',
  '    return None'
].join('\n');

export const ALGORITHM_PYTHON_RUNNER = [
  'import ctypes, json, os, resource, sys',
  'source = open("/workspace/candidate.py", "r", encoding="utf-8").read()',
  'raw = sys.stdin.read()',
  'libc = ctypes.CDLL(None, use_errno=True)',
  'libc.syscall.restype = ctypes.c_long',
  ALGORITHM_PYTHON_CONFINEMENT,
  'if apply_python_confinement(libc) is None:',
  '    sys.exit(78)',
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

function harnessPrelude(language, files = 1) {
  const launch = language === 'python'
    ? "spawn('python3', ['-I', '/workspace/algorithm-python-runner.py'], options)"
    : "spawn(process.execPath, ['--permission', '--frozen-intrinsics', '--v8-pool-size=1', '--max-old-space-size=256', '--allow-fs-read=/workspace/candidate.mjs', '--allow-fs-read=/workspace/algorithm-js-runner.mjs', '/workspace/algorithm-js-runner.mjs'], options)";
  return [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { spawn } from 'node:child_process';",
    "import { availableParallelism } from 'node:os';",
    // The sandbox allows 64 processes and threads, shared by every concurrent test file.
    'const width = Math.max(1, Math.min(Math.floor(4 / ' + files + '), availableParallelism()));',
    'async function pool(items, task) {',
    '  const results = new Array(items.length);',
    '  let next = 0;',
    '  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {',
    '    while (next < items.length) { const index = next++; results[index] = await task(items[index], index); }',
    '  }));',
    '  return results;',
    '}',
    "const options = { stdio: ['pipe', 'ignore', 'ignore', 'pipe'], env: { ...process.env, UV_THREADPOOL_SIZE: '1', OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '1', MKL_NUM_THREADS: '1' } };",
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
    ...harnessPrelude(language, 2),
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
    'const settled = pool(fixtures, fixture => run(fixture.input).then(value => ({ value }), error => ({ error })));',
    'for (const [index, fixture] of fixtures.entries()) {',
    '  test(fixture.id, async () => {',
    '    const outcome = (await settled)[index];',
    '    if (outcome.error) throw outcome.error;',
    '    const result = outcome.value;',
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

const PROPERTY_KINDS = new Set(['finite', 'deterministic', 'varies', 'permutation_invariant', 'scale_equivariant', 'translate_invariant', 'bounded', 'monotonic']);

/**
 * Validate an independent property specification. Cases are generated by the
 * trusted harness from `seed`, so the candidate never sees them in advance and
 * cannot supply the expected answers.
 */
export function normalizeAlgorithmProperties(properties) {
  if (properties == null) return null;
  if (!isRecord(properties) || !isRecord(properties.generator) || !Array.isArray(properties.checks) ||
      properties.checks.length < 1 || properties.checks.length > 6) fail('ALGORITHM_PROPERTIES_INVALID');
  const generator = {};
  const entries = Object.entries(properties.generator);
  if (entries.length < 1 || entries.length > 8) fail('ALGORITHM_PROPERTIES_INVALID');
  for (const [name, spec] of entries) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,31}$/.test(name) || !isRecord(spec)) fail('ALGORITHM_PROPERTIES_INVALID');
    if (spec.kind === 'number' || spec.kind === 'integer') {
      if (!Number.isFinite(spec.min) || !Number.isFinite(spec.max) || !(spec.max > spec.min) || Math.abs(spec.min) > 1e6 || Math.abs(spec.max) > 1e6) {
        fail('ALGORITHM_PROPERTIES_INVALID');
      }
      generator[name] = { kind: spec.kind, min: spec.min, max: spec.max };
    } else if (spec.kind === 'numbers') {
      if (!Number.isInteger(spec.length) || spec.length < 1 || spec.length > 16 ||
          !Number.isFinite(spec.min) || !Number.isFinite(spec.max) || !(spec.max > spec.min)) fail('ALGORITHM_PROPERTIES_INVALID');
      generator[name] = { kind: 'numbers', length: spec.length, min: spec.min, max: spec.max };
    } else fail('ALGORITHM_PROPERTIES_INVALID');
  }
  if (!properties.checks.some(check => check?.kind === 'varies')) fail('ALGORITHM_PROPERTY_VARIATION_REQUIRED');
  const checks = properties.checks.map(check => {
    if (!isRecord(check) || !PROPERTY_KINDS.has(check.kind) || typeof check.output !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,31}$/.test(check.output)) {
      fail('ALGORITHM_PROPERTIES_INVALID');
    }
    if (check.kind === 'finite' || check.kind === 'deterministic' || check.kind === 'varies') return { kind: check.kind, output: check.output };
    if (check.kind === 'bounded') {
      const min = check.min ?? null;
      const max = check.max ?? null;
      if ((min === null && max === null) || (min !== null && !Number.isFinite(min)) || (max !== null && !Number.isFinite(max)) ||
          (min !== null && max !== null && min > max)) fail('ALGORITHM_PROPERTIES_INVALID');
      return { kind: check.kind, output: check.output, min, max };
    }
    const fields = Array.isArray(check.fields) ? check.fields : [];
    if (fields.length < 1 || fields.length > 8 || fields.some(name => !generator[name])) fail('ALGORITHM_PROPERTIES_INVALID');
    if (check.kind === 'monotonic') {
      if (fields.length !== 1 || generator[fields[0]].kind === 'numbers' || !['increasing', 'decreasing'].includes(check.direction)) fail('ALGORITHM_PROPERTIES_INVALID');
      return { kind: check.kind, output: check.output, fields, direction: check.direction };
    }
    if (check.kind === 'permutation_invariant') {
      if (fields.length !== 2) fail('ALGORITHM_PROPERTIES_INVALID');
      return { kind: check.kind, output: check.output, fields };
    }
    if (fields.some(name => generator[name].kind === 'integer') ||
        (check.kind === 'translate_invariant' && fields.some(name => generator[name].kind !== 'numbers' || generator[name].length % (check.stride === 2 ? 2 : 3) !== 0))) {
      fail('ALGORITHM_PROPERTIES_INVALID');
    }
    return { kind: check.kind, output: check.output, fields, ...(check.kind === 'translate_invariant' ? { stride: check.stride === 2 ? 2 : 3 } : {}) };
  });
  const samples = properties.samples ?? 8;
  if (!Number.isInteger(samples) || samples < 4 || samples > 12) fail('ALGORITHM_PROPERTIES_INVALID');
  return { generator, checks, samples, ...(properties.edges === true ? { edges: true } : {}) };
}

function propertyHarnessSource(properties, seed, language, tolerance) {
  return [
    ...harnessPrelude(language),
    'const properties = ' + JSON.stringify(properties) + ';',
    'const tolerance = ' + JSON.stringify(Math.max(tolerance, 1e-9)) + ';',
    'let state = ' + JSON.stringify(seed >>> 0) + ' || 1;',
    'const random = () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state / 4294967296; };',
    'function sample() {',
    '  const input = {};',
    '  for (const [name, spec] of Object.entries(properties.generator)) {',
    '    const one = () => spec.min + (spec.max - spec.min) * random();',
    "    input[name] = spec.kind === 'numbers' ? Array.from({ length: spec.length }, one) : spec.kind === 'integer' ? Math.round(one()) : one();",
    '  }',
    '  return input;',
    '}',
    'async function value(input) {',
    '  const result = await run(input);',
    "  if (result?.kind !== 'output') return { ok: false, reason: 'CANDIDATE_REJECTED_GENERATED_INPUT' };",
    '  return { ok: true, output: JSON.parse(result.output) };',
    '}',
    'const close = (left, right) => {',
    "  if (typeof left === 'number' && typeof right === 'number') return Number.isFinite(left) && Number.isFinite(right) && Math.abs(left - right) <= tolerance * Math.max(1, Math.abs(left), Math.abs(right));",
    '  if (Array.isArray(left) && Array.isArray(right)) return left.length === right.length && left.every((item, index) => close(item, right[index]));',
    '  if (left && right && typeof left === "object" && typeof right === "object") return Object.keys(left).length === Object.keys(right).length && Object.keys(left).every(key => Object.hasOwn(right, key) && close(left[key], right[key]));',
    '  return left === right;',
    '};',
    'const finite = output => {',
    "  if (typeof output === 'number') return Number.isFinite(output);",
    '  if (Array.isArray(output)) return output.every(finite);',
    "  if (output && typeof output === 'object') return Object.values(output).every(finite);",
    '  return true;',
    '};',
    'const numbers = output => typeof output === "number" ? [output] : Array.isArray(output) ? output.flatMap(numbers) : [NaN];',
    "test('properties', async () => {",
    '  const cases = [];',
    '  for (let index = 0; index < properties.samples; index += 1) {',
    '    const input = sample();',
    '    const factors = properties.checks.map(check => check.kind === "scale_equivariant" ? 0.5 + random() * 3 : check.kind === "translate_invariant" ? (random() - 0.5) * 4 : 0);',
    '    cases.push({ input, factors });',
    '  }',
    '  if (properties.edges) {',
    '    for (const edge of ["min", "max"]) {',
    '      const input = {};',
    '      for (const [name, spec] of Object.entries(properties.generator)) {',
    '        const bound = spec.kind === "integer" ? Math.round(spec[edge]) : spec[edge];',
    '        input[name] = spec.kind === "numbers" ? Array.from({ length: spec.length }, () => bound) : bound;',
    '      }',
    '      cases.push({ input, factors: properties.checks.map(check => check.kind === "scale_equivariant" ? 2 : 1) });',
    '    }',
    '  }',
    '  const outcomes = await pool(cases, async ({ input, factors }) => {',
    '    const failures = [];',
    '    const seen = [];',
    '    let checked = 0;',
    '    const base = await value(input);',
    "    if (!base.ok) return { failures: [{ check: 'generated', reason: base.reason, input }], seen, checked };",
    '    for (const [position, check] of properties.checks.entries()) {',
    '      checked += 1;',
    '      const output = base.output?.[check.output];',
    "      if (check.kind === 'varies') { seen.push([check.output, JSON.stringify(output ?? null)]); continue; }",
    "      if (output === undefined) { failures.push({ check: check.kind, reason: 'OUTPUT_FIELD_MISSING', output: check.output, input }); continue; }",
    "      if (check.kind === 'finite') { if (!finite(output)) failures.push({ check: check.kind, input, output }); continue; }",
    "      if (check.kind === 'bounded') {",
    '        const values = numbers(output);',
    '        if (!values.length || values.some(item => !Number.isFinite(item) || (check.min !== null && item < check.min) || (check.max !== null && item > check.max))) failures.push({ check: check.kind, input, output });',
    '        continue;',
    '      }',
    "      if (check.kind === 'monotonic') {",
    '        const name = check.fields[0];',
    '        const spec = properties.generator[name];',
    '        const step = spec.kind === "integer" ? Math.max(1, Math.round((spec.max - spec.min) / 10)) : (spec.max - spec.min) / 10;',
    '        const up = input[name] + step <= spec.max;',
    '        const moved = { ...input, [name]: up ? input[name] + step : input[name] - step };',
    '        const changed = await value(moved);',
    '        const other = changed.ok ? changed.output?.[check.output] : undefined;',
    '        const delta = (up ? other - output : output - other) * (check.direction === "increasing" ? 1 : -1);',
    '        if (!Number.isFinite(output) || !Number.isFinite(other) || delta < -tolerance * Math.max(1, Math.abs(output))) failures.push({ check: check.kind, input, transformed: moved, output, observed: changed.ok ? other : changed.reason });',
    '        continue;',
    '      }',
    '      let next = input;',
    '      let expected = output;',
    "      if (check.kind === 'deterministic') {",
    '        const again = await value(input);',
    '        if (!again.ok || !close(again.output?.[check.output], output)) failures.push({ check: check.kind, input });',
    '        continue;',
    '      }',
    "      if (check.kind === 'permutation_invariant') next = { ...input, [check.fields[0]]: input[check.fields[1]], [check.fields[1]]: input[check.fields[0]] };",
    "      if (check.kind === 'scale_equivariant' || check.kind === 'translate_invariant') {",
    '        const factor = factors[position];',
    '        next = { ...input };',
    '        for (const name of check.fields) {',
    "          next[name] = check.kind === 'scale_equivariant'",
    '            ? (Array.isArray(input[name]) ? input[name].map(item => item * factor) : input[name] * factor)',
    '            : input[name].map((item, position) => item + factor * (position % check.stride === 0 ? 1 : position % check.stride === 1 ? -1 : 0.5));',
    '        }',
    "        if (check.kind === 'scale_equivariant' && typeof output !== 'number') { failures.push({ check: check.kind, reason: 'SCALE_OUTPUT_NOT_NUMERIC' }); continue; }",
    "        if (check.kind === 'scale_equivariant') expected = output * factor;",
    '      }',
    '      const changed = await value(next);',
    '      if (!changed.ok || !close(changed.output?.[check.output], expected)) failures.push({ check: check.kind, input, transformed: next, output, observed: changed.ok ? changed.output?.[check.output] : changed.reason });',
    '    }',
    '    return { failures, seen, checked };',
    '  });',
    '  const failures = outcomes.flatMap(item => item.failures);',
    '  const observed = new Map();',
    '  for (const [key, item] of outcomes.flatMap(outcome => outcome.seen)) observed.set(key, (observed.get(key) ?? new Set()).add(item));',
    '  let checked = outcomes.reduce((sum, item) => sum + item.checked, 0);',
    '  for (const check of properties.checks.filter(item => item.kind === "varies")) {',
    '    checked += 1;',
    '    if ((observed.get(check.output)?.size ?? 0) < 2) failures.push({ check: "varies", output: check.output, reason: "OUTPUT_DID_NOT_VARY" });',
    '  }',
    '  report({ checked, failures: failures.slice(0, 4), failed: failures.length });',
    '});',
    ''
  ].join('\n');
}

function applyHarnessSource(inputs, language) {
  return [
    ...harnessPrelude(language),
    'const inputs = ' + JSON.stringify(inputs) + ';',
    "test('apply', async () => {",
    '  const runs = await pool(inputs.flatMap(input => [input, input]), run);',
    '  const outputs = inputs.map((input, index) => {',
    '    const first = runs[index * 2];',
    '    const second = runs[index * 2 + 1];',
    "    assert.equal(first?.kind, 'output');",
    "    assert.equal(second?.output, first.output, 'ALGORITHM_OUTPUT_NOT_REPRODUCIBLE');",
    '    return JSON.parse(first.output);',
    '  });',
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
    '    if (search.tradeoffs.some(item => !Number.isFinite(metrics[item.metric]))) return { parameters, feasible: false, reason: "OBJECTIVE_UNMEASURED" };',
    '    const kept = Object.fromEntries([search.objective.metric, ...search.tradeoffs.map(item => item.metric), ...search.invariants.map(rule => rule.metric)].map(key => [key, Number.isFinite(metrics[key]) ? metrics[key] : null]));',
    "    return { parameters, metrics: kept, feasible: violated.length === 0, reason: violated.length ? 'INVARIANT_VIOLATED:' + violated.join(',') : null };",
    "  } catch { return { parameters, feasible: false, reason: 'CANDIDATE_EXITED' }; }",
    '}',
    "test('search', async () => {",
    '  const baseline = await measure(search.baseline);',
    '  const tried = [];',
    '  let best = baseline.feasible ? baseline : null;',
    '  const consider = rows => { for (const row of rows) if (row.feasible && (!best || better(row.metrics[search.objective.metric], best.metrics[search.objective.metric]))) best = row; };',
    '  const seen = new Set([JSON.stringify(search.baseline)]);',
    '  const fresh = samples => samples.filter(item => { const key = JSON.stringify(item); if (seen.has(key)) return false; seen.add(key); return true; });',
    '  const explore = search.adaptive ? Math.max(2, Math.ceil(search.samples.length / 2)) : search.samples.length;',
    '  tried.push(...await pool(fresh(search.samples.slice(0, explore)), measure));',
    '  consider(tried);',
    '  let refined = 0;',
    '  let stopped = null;',
    '  if (search.adaptive) {',
    '    let radius = 0.25;',
    '    let stalls = 0;',
    '    let cursor = explore;',
    '    while (tried.length < search.samples.length) {',
    '      const room = Math.min(width, search.samples.length - tried.length);',
    '      const batch = [];',
    '      for (let slot = 0; slot < room; slot += 1) {',
    '        const anchor = search.samples[cursor % search.samples.length];',
    '        cursor += 1;',
    '        if (!best) { batch.push(anchor); continue; }',
    '        batch.push(Object.fromEntries(search.space.map(item => {',
    '          const span = item.max - item.min;',
    '          const offset = ((anchor[item.name] - item.min) / span - 0.5) * 2 * radius * span;',
    '          const raw = Math.min(item.max, Math.max(item.min, best.parameters[item.name] + offset));',
    '          return [item.name, item.integer ? Math.round(raw) : Number(raw.toPrecision(6))];',
    '        })));',
    '      }',
    '      const next = fresh(batch);',
    '      if (!next.length) { stopped = "NO_NEW_CANDIDATES"; break; }',
    '      const before = best;',
    '      const rows = await pool(next, measure);',
    '      tried.push(...rows);',
    '      refined += rows.length;',
    '      consider(rows);',
    '      if (best === before) { stalls += 1; radius /= 2; } else stalls = 0;',
    '      if (stalls >= 3) { stopped = "REFINEMENT_STALLED"; break; }',
    '    }',
    '  }',
    '  const objectives = [search.objective, ...search.tradeoffs];',
    '  const score = (row, item) => item.direction === "minimize" ? row.metrics[item.metric] : -row.metrics[item.metric];',
    '  const feasible = [baseline, ...tried].filter(row => row.feasible);',
    '  const front = search.tradeoffs.length ? feasible.filter(row => !feasible.some(other => other !== row &&',
    '    objectives.every(item => score(other, item) <= score(row, item)) && objectives.some(item => score(other, item) < score(row, item))))',
    '    .sort((left, right) => score(left, search.objective) - score(right, search.objective)).slice(0, 6) : [];',
    '  let replayed = false;',
    '  if (best) {',
    '    const again = await measure(best.parameters);',
    '    replayed = again.feasible && JSON.stringify(again.metrics) === JSON.stringify(best.metrics);',
    '  }',
    '  const shortlist = feasible.slice().sort((left, right) => score(left, search.objective) - score(right, search.objective)).slice(0, 4);',
    '  report({ baseline, shortlist, evaluated: tried.length, refined, stopped, front, rejected: tried.filter(row => !row.feasible).slice(0, 8).map(row => ({ parameters: row.parameters, reason: row.reason })), best: replayed ? best : null, replayed });',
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
  tolerance = 0,
  properties = null,
  propertySeed = null
} = {}) {
  const candidateFiles = validateCandidate(algorithmId, language, source);
  const independent = normalizeAlgorithmProperties(properties);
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
  let status = evaluationStatus(evaluation);
  let independentVerification = { status: 'not_run', reason: independent ? 'DECLARED_FIXTURES_NOT_PASSED' : 'ALGORITHM_PROPERTIES_NOT_DECLARED' };
  if (independent && status === 'passed') {
    const seed = Number.isInteger(propertySeed) ? propertySeed >>> 0 : (Math.floor(Math.random() * 0xffffffff) >>> 0);
    const checked = await runReportedHarness({
      algorithmId, language, source, evaluateCandidate,
      harness: propertyHarnessSource(independent, seed, language, tolerance)
    });
    const failures = checked.report?.failed ?? null;
    independentVerification = {
      status: checked.status === 'passed' && failures === 0 ? 'passed' : checked.status === 'not_run' ? 'not_run' : 'failed',
      reason: checked.status !== 'passed' ? checked.reason : failures === 0 ? 'GENERATED_PROPERTIES_HELD' : 'GENERATED_PROPERTY_FAILED',
      seed,
      samples: independent.samples,
      checks: independent.checks.map(check => check.kind),
      casesChecked: checked.report?.checked ?? 0,
      counterexamples: checked.report?.failures ?? [],
      generatedBy: 'evaluator',
      logsDigest: checked.logsDigest
    };
    if (independentVerification.status !== 'passed') status = independentVerification.status;
  }
  const durationMs = Date.now() - started;
  let baselineComparison = null;
  if (baseline != null && status !== 'not_run') {
    const baselineResult = await evaluateDeclaredAlgorithm({
      algorithmId: baseline.algorithmId ?? (algorithmId.slice(0, 55) + '_baseline'),
      source: baseline.source,
      fixtures, holdout, negatives, constructorId, evaluatorId, evaluateCandidate, tolerance,
      language: baseline.language ?? language, properties, propertySeed: independentVerification.seed ?? null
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
    independentVerification,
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

function sameWithin(left, right, tolerance) {
  if (typeof left === 'number' && typeof right === 'number') return Math.abs(left - right) <= tolerance * Math.max(1, Math.abs(left), Math.abs(right));
  if (Array.isArray(left) && Array.isArray(right)) return left.length === right.length && left.every((item, index) => sameWithin(item, right[index], tolerance));
  if (isRecord(left) && isRecord(right)) {
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && sameWithin(left[key], right[key], tolerance));
  }
  return left === right;
}

/** Differential test: the candidate and a reference must agree on inputs generated from the recorded seed. */
export async function compareAlgorithmReference({ candidate, reference, properties, seed, tolerance = 0, evaluateCandidate = evaluateIsolatedCandidate }) {
  let state = (seed >>> 0) || 1;
  const random = () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state / 4294967296; };
  const inputs = Array.from({ length: Math.min(8, properties.samples) }, () => Object.fromEntries(Object.entries(properties.generator).map(([name, spec]) => {
    const one = () => spec.min + (spec.max - spec.min) * random();
    return [name, spec.kind === 'numbers' ? Array.from({ length: spec.length }, one) : spec.kind === 'integer' ? Math.round(one()) : one()];
  })));
  const expected = await applyAlgorithm({ ...reference, inputs, evaluateCandidate });
  const actual = expected.status === 'passed' ? await applyAlgorithm({ ...candidate, inputs, evaluateCandidate }) : null;
  const base = { seed, samples: inputs.length, referenceDigest: sha256Text(reference.source), inputDigest: digestValue(inputs) };
  if (expected.status !== 'passed') return { ...base, status: expected.status, reason: 'ALGORITHM_REFERENCE_FAILED' };
  if (actual.status !== 'passed') return { ...base, status: actual.status, reason: actual.reason };
  const mismatches = inputs.flatMap((input, index) => sameWithin(actual.outputs[index], expected.outputs[index], Math.max(tolerance, 1e-9))
    ? [] : [{ input, expected: expected.outputs[index], observed: actual.outputs[index] }]);
  return { ...base, status: mismatches.length ? 'failed' : 'passed', reason: mismatches.length ? 'ALGORITHM_REFERENCE_MISMATCH' : null, mismatches: mismatches.slice(0, 2) };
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
  const tradeoffs = Array.isArray(search.tradeoffs) ? search.tradeoffs : [];
  if (tradeoffs.length > 3 || tradeoffs.some(item => !metric(item?.metric) || !['minimize', 'maximize'].includes(item.direction)) ||
      new Set([search.objective.metric, ...tradeoffs.map(item => item.metric)]).size !== tradeoffs.length + 1) fail('ALGORITHM_SEARCH_OBJECTIVE_INVALID');
  return {
    context,
    baseline: Object.fromEntries(names.map(name => [name, search.baseline[name]])),
    objective: { metric: search.objective.metric, direction: search.objective.direction },
    tradeoffs: tradeoffs.map(({ metric: name, direction }) => ({ metric: name, direction })),
    adaptive: search.adaptive === true,
    space: search.parameters.map(item => ({ name: item.name, min: item.min, max: item.max, integer: item.integer === true })),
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
  const selected = improved ? report.best : (report?.baseline?.feasible ? report.baseline : null);
  const sourceDigest = sha256Text(source);
  return Object.freeze({
    schema: 'nyaninja/algorithm-parameter-search/v1',
    status: ran.status,
    reason: ran.reason ?? (ran.status === 'passed' ? null : 'ALGORITHM_SEARCH_FAILED'),
    searchDigest: digestValue(normalized),
    sourceDigest,
    selectedDigest: selected ? digestValue({ sourceDigest, context: normalized.context, parameters: selected.parameters, metrics: selected.metrics }) : null,
    objective: normalized.objective,
    invariants: normalized.invariants,
    baseline: report?.baseline ?? null,
    selected,
    ...(normalized.adaptive ? { strategy: 'adaptive', refined: report?.refined ?? 0, stopped: report?.stopped ?? null } : {}),
    ...(normalized.tradeoffs.length ? { tradeoffs: normalized.tradeoffs, paretoFront: report?.front ?? [] } : {}),
    outcome: !report ? 'not_measured' : improved ? 'improved' : report.best ? 'baseline_retained' : 'no_feasible_candidate',
    evaluated: report?.evaluated ?? 0,
    rejected: report?.rejected ?? [],
    shortlist: Array.isArray(report?.shortlist) ? report.shortlist.slice(0, 4) : [],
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
const PROPERTIES_SCHEMA = {
  type: 'object',
  description: 'Independent verification. generator maps input fields to {kind: number|integer|numbers, min, max, length}. checks are {kind: finite|deterministic|varies|permutation_invariant|scale_equivariant|translate_invariant|bounded|monotonic, output, fields, stride, min, max, direction}. One check must be varies, so a constant answer cannot pass. The evaluator generates unseen inputs and the candidate cannot supply expected answers. Required to store a method.',
  properties: { generator: { type: 'object' }, checks: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'object' } }, samples: { type: 'integer', minimum: 4, maximum: 12 }, edges: { type: 'boolean' } },
  required: ['generator', 'checks'],
  additionalProperties: false
};
const SEARCH_SCHEMA = {
  type: 'object',
  properties: {
    context: { type: 'object' },
    baseline: { type: 'object' },
    parameters: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'object', properties: { name: { type: 'string' }, min: { type: 'number' }, max: { type: 'number' }, integer: { type: 'boolean' } }, required: ['name', 'min', 'max'], additionalProperties: false } },
    objective: { type: 'object', properties: { metric: { type: 'string' }, direction: { type: 'string', enum: ['minimize', 'maximize'] } }, required: ['metric', 'direction'], additionalProperties: false },
    invariants: { type: 'array', maxItems: 8, items: { type: 'object', properties: { metric: { type: 'string' }, op: { type: 'string', enum: ['lte', 'gte', 'eq'] }, value: { type: 'number' } }, required: ['metric', 'op', 'value'], additionalProperties: false } },
    tradeoffs: { type: 'array', maxItems: 3, items: { type: 'object', properties: { metric: { type: 'string' }, direction: { type: 'string', enum: ['minimize', 'maximize'] } }, required: ['metric', 'direction'], additionalProperties: false } },
    adaptive: { type: 'boolean', description: 'Spend the second half of the budget refining around the best feasible candidate and stop when refinement stalls.' },
    budget: { type: 'integer', minimum: 2, maximum: 24 }
  },
  required: ['baseline', 'parameters', 'objective'],
  additionalProperties: false
};
const unboundEvaluator = async () => ({ status: 'not_run', reason: 'REPAIR_SANDBOX_BINDING_UNAVAILABLE' });

async function searchVerifiedMethod({ candidate, search, contract, evaluateCandidate, onSearched }) {
  if (search == null) return null;
  const normalized = normalizeSearch(search);
  if (contract && !matchesAlgorithmShape(contract, { ...normalized.context, ...normalized.baseline })) {
    return { status: 'refused', reason: 'ALGORITHM_CONTRACT_MISMATCH', contract };
  }
  const searched = await searchAlgorithmParameters({ ...candidate, search, evaluateCandidate });
  if (onSearched && searched.status === 'passed' && searched.selectedDigest && searched.replayed === true) {
    onSearched(Object.freeze({
      selectedDigest: searched.selectedDigest, sourceDigest: searched.sourceDigest,
      inputs: { ...normalized.context, ...searched.selected.parameters },
      metrics: searched.selected.metrics
    }));
  }
  return searched;
}

export function createAlgorithmEvaluateTool({
  emit, evaluateCandidate = null, methodLibrary = null, environmentDigest = null, onVerified = null, onSearched = null
} = {}) {
  const evaluator = evaluateCandidate ?? unboundEvaluator;
  return {
    name: 'algorithm_evaluate',
    description: 'Run a JavaScript module or Python file exporting solve(input) against declared fixtures in the isolated Laboratory evaluator. Requires at least two distinct acceptance fixtures, one distinct holdout and one negative control that solve must reject. properties makes the evaluator generate unseen inputs and check declared invariants such as determinism, permutation invariance, scale equivariance and translation invariance; storing a method requires those generated checks to pass. Optional alternatives are evaluated on the same fixtures and the first passing candidate is selected. Optional search samples a parameter space in one isolated run, keeps only candidates that satisfy every invariant, and replays the winner; adaptive refines around the best candidate and tradeoffs reports a Pareto front; search.selectedDigest can bind the winning inputs into a method-backed Blender script in the same run; a better measurement is not visual quality. Fixtures are caller-declared, so a pass is not a verified general skill. Does not grant permission, admit or promote.',
    risk: 'read',
    version: '1.2.0',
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
        reference: { ...CANDIDATE_SCHEMA, description: 'Reference implementation compared with the candidate on evaluator-generated inputs. Requires properties.' },
        alternatives: { type: 'array', maxItems: 3, items: CANDIDATE_SCHEMA },
        search: SEARCH_SCHEMA,
        properties: PROPERTIES_SCHEMA,
        persistMethod: { type: 'boolean' },
        applicability: { type: 'array', maxItems: 12, items: { type: 'string', maxLength: 80 } },
        limitations: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 120 } }
      },
      required: ['algorithmId', 'source', 'fixtures', 'holdout', 'negatives'],
      additionalProperties: false
    },
    execute: async ({
      algorithmId, source, fixtures, holdout, negatives, language = 'javascript', tolerance = 0,
      baseline = null, reference = null, alternatives = [], search = null, persistMethod = false, applicability = [], limitations = [], properties = null
    }) => {
      if (reference != null && properties == null) fail('ALGORITHM_REFERENCE_NEEDS_PROPERTIES');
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
          evaluation = await evaluateDeclaredAlgorithm({ ...suite, ...candidate, baseline: chosen ? null : baseline, properties });
        } catch (error) {
          if (!attempts.length) throw error;
          attempts.push({ algorithmId: candidate.algorithmId, status: 'rejected', reason: String(error?.message ?? error).slice(0, 80) });
          continue;
        }
        let compared = null;
        if (reference != null) {
          compared = evaluation.status === 'passed'
            ? await compareAlgorithmReference({ candidate, reference: { algorithmId: reference.algorithmId ?? 'reference_method', source: reference.source, language: reference.language ?? language },
              properties: normalizeAlgorithmProperties(properties), seed: evaluation.independentVerification.seed, tolerance, evaluateCandidate: evaluator })
            : { status: 'not_run', reason: 'ALGORITHM_NOT_PASSED' };
          if (evaluation.status === 'passed' && compared.status !== 'passed') {
            evaluation = Object.freeze({ ...evaluation, status: compared.status, reason: compared.reason ?? 'ALGORITHM_REFERENCE_MISMATCH' });
          }
        }
        attempts.push({ algorithmId: candidate.algorithmId, status: evaluation.status, reason: evaluation.reason, sourceDigest: evaluation.sourceDigest, durationMs: evaluation.durationMs });
        if (!chosen || (chosen.result.status !== 'passed' && evaluation.status === 'passed')) chosen = { candidate, result: evaluation, differential: compared };
        if (evaluation.status !== 'failed' || compared?.reason === 'ALGORITHM_REFERENCE_FAILED') break;
      }
      const { candidate, result, differential } = chosen;
      let storedMethod = null;
      if (persistMethod === true) {
        if (result.status !== 'passed' || result.independentVerification?.status !== 'passed' || !methodLibrary || typeof environmentDigest !== 'string') {
          storedMethod = { status: 'not_run', reason: result.status !== 'passed' ? 'ALGORITHM_NOT_PASSED'
            : result.independentVerification?.status !== 'passed' ? 'ALGORITHM_INDEPENDENT_VERIFICATION_REQUIRED' : 'ALGORITHM_METHOD_STORE_UNAVAILABLE' };
        } else {
          try {
            await methodLibrary.hydrate();
            const record = await methodLibrary.remember(createAlgorithmMethodRecord({
              ...candidate, version: methodLibrary.nextVersion(candidate.algorithmId), evaluation: result, environmentDigest,
              applicability, limitations: ['caller_declared_fixtures', ...limitations], properties: normalizeAlgorithmProperties(properties)
            }));
            storedMethod = { status: 'stored', identity: record.identity, version: record.version, grantsPermission: false };
            onVerified?.(record);
          } catch (error) {
            storedMethod = { status: 'not_run', reason: String(error?.message ?? error).slice(0, 80) };
          }
        }
      }
      const searched = search == null ? null : result.status === 'passed'
        ? await searchVerifiedMethod({ candidate, search, evaluateCandidate: evaluator, onSearched })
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
        ...(differential ? { differential } : {}),
        ...(storedMethod ? { storedMethod } : {}),
        ...(searched ? { search: searched } : {})
      };
    }
  };
}

function lineageIds(library, method, seen = new Set(), ids = new Set()) {
  if (!method || seen.has(method.identity)) return ids;
  seen.add(method.identity);
  ids.add(method.algorithmId);
  for (const parent of method.composition?.parents ?? []) {
    ids.add(parent.algorithmId);
    lineageIds(library, library.get(parent.identity), seen, ids);
  }
  return ids;
}

function priorAlgorithmEvidence(history, receipts, method) {
  const rows = Array.isArray(receipts) ? receipts : [];
  const refusals = rows.filter(row => row?.kind === 'tool' && row.name === 'algorithm_method_reuse' &&
    row.output?.identity === method.identity && row.output.status === 'refused').slice(-3)
    .map(row => ({ reason: String(row.output.reason ?? 'refused').slice(0, 80), historical: row.historical === true }));
  return {
    successfulReuses: history.passed,
    failedReuses: history.failed,
    lastReuseStatus: history.recent.at(-1)?.status ?? null,
    failedUses: history.recent.filter(item => item.status === 'failed'),
    recent: history.recent,
    refusals
  };
}

export function createAlgorithmMethodTool({ library, environmentDigest, evaluateCandidate = null, emit = null, onVerified = null, onSearched = null, getReceipts = null } = {}) {
  const evaluator = evaluateCandidate ?? unboundEvaluator;
  return {
    name: 'algorithm_method_reuse',
    idempotency: 'per_call',
    description: 'Discover, re-verify, apply, compose or revoke stored algorithm methods. compose chains 2-4 stored methods into one new candidate and verifies that whole candidate on its own fixtures and properties; parent approval is not inherited. discover lists methods, why each is or is not reusable, and its measured reuse history across missions. reuse re-evaluates one method on new fixtures for the current task and only then applies it to inputs or runs search on it. Revoked, superseded, stale, tampered, incompatible or environment-mismatched methods are refused. Grants no permission.',
    risk: 'read',
    version: '1.3.0',
    capabilities: ['mission.research'],
    effects: [],
    timeoutMs: 120_000,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['discover', 'reuse', 'compose', 'revoke'] },
        steps: { type: 'array', minItems: 2, maxItems: 4, items: { type: 'object', properties: {
          identity: { type: 'string', pattern: '^[a-f0-9]{64}$' },
          bind: { type: 'object', description: 'Rename carried fields: { thisStepInput: earlierField }.' }
        }, required: ['identity'], additionalProperties: false } },
        expose: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 64 }, description: 'Intermediate stage outputs returned beside the final stage output.' },
        algorithmId: { type: 'string', minLength: 2, maxLength: 64 },
        tolerance: { type: 'number', minimum: 0 },
        properties: PROPERTIES_SCHEMA,
        search: SEARCH_SCHEMA,
        persistMethod: { type: 'boolean' },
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
      fixtures, holdout, negatives, inputs = null, reason = 'revoked',
      steps = null, algorithmId = null, tolerance = 0, properties = null, persistMethod = false, search = null, expose = []
    } = {}) => {
      if (!library) return { status: 'not_run', reason: 'ALGORITHM_METHOD_STORE_UNAVAILABLE', methods: [] };
      await library.hydrate();
      const probe = inputs?.[0] ?? fixtures?.[0]?.input;
      const assess = item => library.assess(item.identity, {
        source: item.source, environmentDigest, language, applicability,
        ...(probe !== undefined ? { input: probe } : {})
      });
      const receipts = typeof getReceipts === 'function' ? getReceipts() ?? [] : [];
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
        ...(item.measured ? { measured: item.measured } : {}),
        ...(item.composition ? { composition: item.composition } : {}),
        reuse: assess(item),
        provenance: library.provenance(item.identity),
        priorEvidence: priorAlgorithmEvidence(library.usage(item.identity), receipts, item)
      })).sort((left, right) => Number(right.reuse.reusable) - Number(left.reuse.reusable) ||
        algorithmUsageRank(library.usage(right.identity)) - algorithmUsageRank(library.usage(left.identity)));
      if (action === 'discover') {
        const selected = identity ? methods.find(item => item.identity === identity) ?? null : null;
        return { status: 'ok', methods: methods.slice(0, 12), selected, grantsPermission: false };
      }
      if (action === 'revoke') {
        if (!identity || !library.get(identity)) return { status: 'failed', reason: 'ALGORITHM_METHOD_MISSING' };
        return library.revoke(identity, reason);
      }
      if (action === 'compose') {
        const refused = (why, extra = {}) => ({ status: 'refused', reason: why, ...extra, parentVerificationInherited: false, grantsPermission: false });
        if (!Array.isArray(steps) || typeof algorithmId !== 'string') return refused('ALGORITHM_COMPOSITION_STEPS_INVALID');
        const parents = [];
        for (const step of steps) {
          const method = library.get(step?.identity);
          if (!method) return refused('ALGORITHM_METHOD_MISSING', { identity: step?.identity ?? null });
          const eligibility = library.assess(method.identity, { source: method.source, environmentDigest, language });
          if (!eligibility.reusable) return refused(eligibility.reason, { identity: method.identity });
          if (lineageIds(library, method).has(algorithmId)) return refused('ALGORITHM_COMPOSITION_ID_CONFLICT');
          parents.push({ method, bind: step.bind ?? {} });
        }
        let composed;
        try {
          const provided = Array.isArray(fixtures) && fixtures.length ? describeAlgorithmShape(fixtures.map(item => item?.input)).fields : {};
          composed = composeAlgorithmMethods(parents, { provided, expose });
        } catch (error) {
          return refused(String(error?.message ?? error).slice(0, 80));
        }
        const candidate = { algorithmId, language: composed.language, source: composed.source };
        const verification = await evaluateDeclaredAlgorithm({ ...candidate, fixtures, holdout, negatives, tolerance, properties, evaluateCandidate: evaluator });
        const compositionDigest = composed.plan.compositionDigest;
        const verdict = verifyAlgorithmComposition({ plan: composed.plan, verification: {
          independent: verification.independentVerification?.status === 'passed',
          status: verification.status, compositionDigest,
          evaluatorId: verification.evaluatorId, constructorId: verification.constructorId
        } });
        const composition = { compositionDigest, parents: composed.parents };
        const head = { algorithmId, composition, parentVerificationInherited: false, grantsPermission: false };
        if (verdict.status !== 'passed') {
          return { status: verification.status === 'passed' ? 'not_run' : verification.status, reason: verdict.reason, ...head, verification };
        }
        let applied = null;
        if (inputs) {
          if (inputs.some(input => !matchesAlgorithmShape(verification.contract.input, input))) return refused('ALGORITHM_CONTRACT_MISMATCH', { composition });
          applied = await applyAlgorithm({ ...candidate, inputs, evaluateCandidate: evaluator });
          if (applied.status !== 'passed') return { status: applied.status, reason: applied.reason, ...head, verification };
          if (applied.outputs.some(output => !matchesAlgorithmShape(verification.contract.output, output))) {
            return { status: 'failed', reason: 'ALGORITHM_OUTPUT_CONTRACT_MISMATCH', ...head, verification };
          }
        }
        let storedMethod = null;
        if (persistMethod === true) {
          try {
            const record = await library.remember(createAlgorithmMethodRecord({
              ...candidate, version: library.nextVersion(algorithmId), evaluation: verification, environmentDigest,
              applicability: applicability ? [applicability] : [], limitations: ['caller_declared_fixtures', 'composition'],
              dependencies: composed.dependencies, properties: normalizeAlgorithmProperties(properties), composition
            }));
            onVerified?.(record);
            storedMethod = { status: 'stored', identity: record.identity, version: record.version, grantsPermission: false };
          } catch (error) {
            storedMethod = { status: 'not_run', reason: String(error?.message ?? error).slice(0, 80) };
          }
        }
        const searched = await searchVerifiedMethod({ candidate, search, contract: verification.contract?.input, evaluateCandidate: evaluator, onSearched });
        emit?.({ type: 'algorithm.composition_verified', algorithmId, compositionDigest, status: 'passed' });
        return { status: 'passed', ...head, applied, ...(searched ? { search: searched } : {}), ...(storedMethod ? { storedMethod } : {}), verification };
      }
      const target = identity ?? methods.find(item => item.reuse.reusable)?.identity ?? null;
      const method = target ? library.get(target) : null;
      if (!method) return { status: 'refused', reason: 'ALGORITHM_METHOD_MISSING', methods: methods.slice(0, 12), grantsPermission: false };
      const eligibility = assess(method);
      if (!eligibility.reusable) return { status: 'refused', reason: eligibility.reason, identity: method.identity, grantsPermission: false };
      const candidate = { algorithmId: method.algorithmId, language: method.language, source: method.source };
      const verification = await evaluateDeclaredAlgorithm({
        ...candidate, fixtures, holdout, negatives, tolerance: method.tolerance ?? 0, evaluateCandidate: evaluator,
        properties: method.properties ?? null
      });
      if (verification.fixtureDigest === method.fixtureDigest) {
        return { status: 'refused', reason: 'ALGORITHM_REUSE_NEEDS_NEW_FIXTURES', identity: method.identity, grantsPermission: false };
      }
      const recordUse = async (status, failure = null) => {
        try {
          await library.recordUse(method.identity, {
            status, reason: failure, fixtureDigest: verification.fixtureDigest, durationMs: verification.durationMs, applicability
          });
          return 'recorded';
        } catch (error) {
          return String(error?.message ?? error).slice(0, 80);
        }
      };
      if (verification.status !== 'passed') {
        // Only a measured failure counts against the method; an unavailable evaluator does not.
        const usage = verification.status === 'failed' ? await recordUse('failed', verification.reason ?? 'ALGORITHM_REUSE_NOT_VERIFIED') : 'not_run';
        return { status: verification.status, reason: 'ALGORITHM_REUSE_NOT_VERIFIED', identity: method.identity, usage, verification, grantsPermission: false };
      }
      let applied = null;
      if (inputs) {
        if (inputs.some(input => !matchesAlgorithmShape(method.contract?.input, input))) {
          return { status: 'refused', reason: 'ALGORITHM_CONTRACT_MISMATCH', identity: method.identity, grantsPermission: false };
        }
        applied = await applyAlgorithm({ ...candidate, inputs, evaluateCandidate: evaluator });
        if (applied.status !== 'passed') return { status: applied.status, reason: applied.reason, identity: method.identity, verification, applied, grantsPermission: false };
        if (applied.outputs.some(output => !matchesAlgorithmShape(method.contract?.output, output))) {
          const usage = await recordUse('failed', 'ALGORITHM_OUTPUT_CONTRACT_MISMATCH');
          return { status: 'failed', reason: 'ALGORITHM_OUTPUT_CONTRACT_MISMATCH', identity: method.identity, usage, verification, grantsPermission: false };
        }
      }
      const usage = await recordUse('passed');
      onVerified?.(method);
      const searched = await searchVerifiedMethod({ candidate, search, contract: method.contract?.input, evaluateCandidate: evaluator, onSearched });
      emit?.({ type: 'algorithm.method_reused', algorithmId: method.algorithmId, identity: method.identity, status: 'passed' });
      return {
        status: 'passed',
        identity: method.identity,
        algorithmId: method.algorithmId,
        version: method.version,
        language: method.language,
        provenance: library.provenance(method.identity),
        usage,
        applied,
        ...(searched ? { search: searched } : {}),
        source: method.source,
        verification,
        grantsPermission: false
      };
    }
  };
}
