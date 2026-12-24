/**
 * Conservative source-dependency scan for JavaScript modules.
 * Static relative imports are resolved later by the dependency graph.
 * Dynamic or computed specifiers stay unresolved. Comments and strings are
 * skipped so textual mentions are not treated as dependencies.
 */

const isIdent = char => /[A-Za-z0-9_$]/.test(char);

function skipString(source, index, quote) {
  index += 1;
  while (index < source.length) {
    const char = source[index];
    if (char === '\\') { index += 2; continue; }
    if (char === quote) return index + 1;
    if (quote !== '`' && (char === '\n' || char === '\r')) return index;
    index += 1;
  }
  return index;
}

function skipLineComment(source, index) {
  const end = source.indexOf('\n', index + 2);
  return end === -1 ? source.length : end + 1;
}

function skipBlockComment(source, index) {
  const end = source.indexOf('*/', index + 2);
  return end === -1 ? source.length : end + 2;
}

function skipTrivia(source, index) {
  while (index < source.length) {
    const char = source[index];
    if (char === ' ' || char === '\t' || char === '\n' || char === '\r') { index += 1; continue; }
    if (char === '/' && source[index + 1] === '/') { index = skipLineComment(source, index); continue; }
    if (char === '/' && source[index + 1] === '*') { index = skipBlockComment(source, index); continue; }
    break;
  }
  return index;
}

function readStringLiteral(source, index) {
  const quote = source[index];
  if (quote !== '"' && quote !== "'") return null;
  let value = '';
  index += 1;
  while (index < source.length) {
    const char = source[index];
    if (char === '\\') {
      value += source[index + 1] ?? '';
      index += 2;
      continue;
    }
    if (char === quote) return { value, end: index + 1 };
    if (char === '\n' || char === '\r') return null;
    value += char;
    index += 1;
  }
  return null;
}

function readWord(source, index) {
  if (!isIdent(source[index]) || /[0-9]/.test(source[index])) return null;
  let end = index + 1;
  while (end < source.length && isIdent(source[end])) end += 1;
  return { word: source.slice(index, end), end };
}

function skipBalanced(source, index, open, close) {
  let depth = 0;
  while (index < source.length) {
    const char = source[index];
    if (char === '"' || char === "'" || char === '`') { index = skipString(source, index, char); continue; }
    if (char === '/' && source[index + 1] === '/') { index = skipLineComment(source, index); continue; }
    if (char === '/' && source[index + 1] === '*') { index = skipBlockComment(source, index); continue; }
    if (char === open) depth += 1;
    else if (char === close) {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
    index += 1;
  }
  return index;
}

/**
 * @returns {{ specifiers: string[], unresolved: Array<{ specifier: string, reason: string }> }}
 */
export function scanSourceDependencies(content) {
  const source = typeof content === 'string' ? content : '';
  const specifiers = [];
  const unresolved = [];
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (char === '"' || char === "'" || char === '`') { index = skipString(source, index, char); continue; }
    if (char === '/' && source[index + 1] === '/') { index = skipLineComment(source, index); continue; }
    if (char === '/' && source[index + 1] === '*') { index = skipBlockComment(source, index); continue; }
    if (!isIdent(char) || (index > 0 && isIdent(source[index - 1]))) { index += 1; continue; }
    const word = readWord(source, index);
    if (!word) { index += 1; continue; }
    if (word.word === 'import' || word.word === 'export' || word.word === 'require') {
      let cursor = skipTrivia(source, word.end);
      if (word.word === 'require' || (word.word === 'import' && source[cursor] === '(')) {
        if (source[cursor] !== '(') { index = word.end; continue; }
        cursor = skipTrivia(source, cursor + 1);
        const literal = readStringLiteral(source, cursor);
        if (literal) specifiers.push(literal.value);
        else unresolved.push({ specifier: '*', reason: word.word === 'require' ? 'dynamic_require' : 'dynamic_import' });
        index = word.end;
        continue;
      }
      // Walk until a from-clause or statement end. Side-effect import "x" is also a dependency.
      const sideEffect = readStringLiteral(source, cursor);
      if (word.word === 'import' && sideEffect) {
        specifiers.push(sideEffect.value);
        index = sideEffect.end;
        continue;
      }
      let sawFrom = false;
      while (cursor < source.length) {
        const next = source[cursor];
        if (next === '"' || next === "'" || next === '`') { cursor = skipString(source, cursor, next); continue; }
        if (next === '/' && source[cursor + 1] === '/') { cursor = skipLineComment(source, cursor); continue; }
        if (next === '/' && source[cursor + 1] === '*') { cursor = skipBlockComment(source, cursor); continue; }
        if (next === '{') { cursor = skipBalanced(source, cursor, '{', '}'); continue; }
        if (next === ';') break;
        const token = readWord(source, cursor);
        if (token?.word === 'from') {
          cursor = skipTrivia(source, token.end);
          const literal = readStringLiteral(source, cursor);
          if (literal) specifiers.push(literal.value);
          else unresolved.push({ specifier: '*', reason: 'dynamic_from' });
          sawFrom = true;
          break;
        }
        if (token) { cursor = token.end; continue; }
        cursor += 1;
      }
      index = sawFrom ? cursor : word.end;
      continue;
    }
    index = word.end;
  }
  return { specifiers: [...new Set(specifiers)], unresolved };
}
