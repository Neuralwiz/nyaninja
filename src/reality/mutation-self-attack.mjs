/**
 * Parser-based mutation classification for existing repair and verifier paths.
 * Missing or inapplicable mutations are not successful verification.
 */
import { parse } from 'acorn';

const COMPARISON = new Map([
  ['===', '!=='],
  ['!==', '==='],
  ['==', '!='],
  ['!=', '=='],
  ['>=', '<'],
  ['<=', '>']
]);

function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach(child => walk(child, visit));
    else if (value && typeof value === 'object' && typeof value.type === 'string') walk(value, visit);
  }
}

export function generateParserMutants(sourceText = '', { maxMutants = 4 } = {}) {
  let ast;
  try {
    ast = parse(String(sourceText), { ecmaVersion: 'latest', sourceType: 'module', locations: false });
  } catch {
    return { status: 'invalid_source', mutants: [] };
  }
  const mutants = [];
  walk(ast, node => {
    if (mutants.length >= maxMutants) return;
    if (node.type === 'BinaryExpression' && COMPARISON.has(node.operator) &&
        Number.isSafeInteger(node.start) && Number.isSafeInteger(node.end)) {
      const slice = String(sourceText).slice(node.start, node.end);
      const nextOperator = COMPARISON.get(node.operator);
      const mutatedSlice = slice.replace(node.operator, nextOperator);
      if (mutatedSlice !== slice) {
        mutants.push({
          rule: 'flip_' + node.operator,
          start: node.start,
          end: node.end,
          code: String(sourceText).slice(0, node.start) + mutatedSlice + String(sourceText).slice(node.end)
        });
      }
    }
    if (node.type === 'Literal' && typeof node.value === 'boolean' &&
        Number.isSafeInteger(node.start) && Number.isSafeInteger(node.end)) {
      mutants.push({
        rule: node.value ? 'flip_bool_true' : 'flip_bool_false',
        start: node.start,
        end: node.end,
        code: String(sourceText).slice(0, node.start) + String(!node.value) + String(sourceText).slice(node.end)
      });
    }
  });
  return { status: mutants.length ? 'generated' : 'no_mutant_applicable', mutants: mutants.slice(0, maxMutants) };
}

export function classifyMutationOutcome({
  generated = null,
  applied = false,
  equivalent = false,
  timedOut = false,
  infrastructureFailed = false,
  testsFailed = null
} = {}) {
  if (!generated || generated.status === 'invalid_source') {
    return { status: 'invalid_mutation', verification: 'not_run', countsAsSuccess: false };
  }
  if (generated.status === 'no_mutant_applicable' || !generated.mutants?.length) {
    return { status: 'missing_or_inapplicable', verification: 'not_run', countsAsSuccess: false };
  }
  if (!applied) return { status: 'not_applied', verification: 'not_run', countsAsSuccess: false };
  if (infrastructureFailed) return { status: 'infrastructure_failure', verification: 'not_run', countsAsSuccess: false };
  if (timedOut) return { status: 'timeout', verification: 'not_run', countsAsSuccess: false };
  if (equivalent) return { status: 'equivalent_mutant', verification: 'inconclusive', countsAsSuccess: false };
  if (testsFailed === true) return { status: 'mutant_killed', verification: 'passed', countsAsSuccess: true };
  if (testsFailed === false) return { status: 'surviving_mutant', verification: 'failed', countsAsSuccess: false };
  return { status: 'unknown', verification: 'not_run', countsAsSuccess: false };
}

export function evolveGapCases({ gaps = [], maxNew = 4 } = {}) {
  if (!Array.isArray(gaps) || !Number.isSafeInteger(maxNew) || maxNew < 1) {
    throw new Error('GAP_EVOLUTION_INPUT_INVALID');
  }
  return gaps.slice(0, maxNew).map((gap, index) => ({
    id: 'gap-case-' + (index + 1),
    parent: gap?.id ?? gap?.reason ?? 'unknown',
    check: gap?.check ?? gap?.reason ?? 'unspecified',
    frozenAcceptance: true
  }));
}
