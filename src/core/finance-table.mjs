const fail = (code, line) => { throw new Error(line ? code + ':' + line : code); };

function parseLine(line, delimiter, row) {
  const values = [];
  let value = '', quoted = false, closed = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quoted) {
      if (char !== '"') value += char;
      else if (line[i + 1] === '"') { value += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (char === delimiter) {
      values.push(value); value = ''; closed = false;
    } else if (closed) fail('FINANCE_TABLE_QUOTING_INVALID', row);
    else if (char !== '"') value += char;
    else if (value) fail('FINANCE_TABLE_QUOTING_INVALID', row);
    else quoted = true;
  }
  if (quoted) fail('FINANCE_TABLE_QUOTING_INVALID', row);
  return [...values, value];
}

function detectDelimiter(header) {
  const counts = [[';', 0], [',', 0], ['\t', 0]];
  for (const [delimiter] of counts) {
    // Count separators outside quotes.
    let quoted = false, n = 0;
    for (let i = 0; i < header.length; i++) {
      if (header[i] === '"') quoted = !quoted;
      else if (!quoted && header[i] === delimiter) n++;
    }
    counts.find(item => item[0] === delimiter)[1] = n;
  }
  counts.sort((a, b) => b[1] - a[1]);
  if (counts[0][1] < 1) fail('FINANCE_TABLE_DELIMITER_INVALID');
  return counts[0][0];
}

const REF = /^(referens|reference|ref|id|ver|vernr|faktura|invoice|ocr)$/i;
const AMOUNT = /^(belopp|amount|sum|summa|saldo)$/i;
const CURRENCY = /^(valuta|currency|unit|enhet)$/i;
const DATE = /^(datum|date|bokfdag|transdag)$/i;
const TEXT = /^(text|beskrivning|description|namn|motpart|leverantor|leverantör)$/i;

function pick(headers, pattern) {
  const matches = headers.map((header, index) => pattern.test(header.trim()) ? index : -1).filter(index => index >= 0);
  return matches.length === 1 ? matches[0] : matches.length === 0 ? null : 'ambiguous';
}

export function parseFinanceTable(content, { maxChars = 240_000, maxRows = 8_000 } = {}) {
  if (typeof content !== 'string' || content.length < 3 || content.length > maxChars || content.includes('\0')) {
    fail('FINANCE_TABLE_CONTENT_INVALID');
  }
  const lines = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n$/, '').split('\n');
  if (lines.length < 2) fail('FINANCE_TABLE_EMPTY');
  const delimiter = detectDelimiter(lines[0]);
  const headers = parseLine(lines[0], delimiter, 1).map(header => header.trim());
  if (headers.some(header => !header) || new Set(headers).size !== headers.length) fail('FINANCE_TABLE_HEADER_INVALID');
  const reference = pick(headers, REF);
  const amount = pick(headers, AMOUNT);
  const currency = pick(headers, CURRENCY);
  const date = pick(headers, DATE);
  const text = pick(headers, TEXT);
  if (reference === 'ambiguous' || amount === 'ambiguous' || currency === 'ambiguous') fail('FINANCE_TABLE_COLUMNS_AMBIGUOUS');
  if (reference == null || amount == null) fail('FINANCE_TABLE_COLUMNS_MISSING');
  const rows = [];
  for (let index = 1; index < lines.length; index++) {
    if (!lines[index].trim()) continue;
    if (rows.length >= maxRows) fail('FINANCE_TABLE_ROW_LIMIT');
    const cells = parseLine(lines[index], delimiter, index + 1);
    if (cells.length !== headers.length) fail('FINANCE_TABLE_ROW_INVALID', index + 1);
    const ref = cells[reference]?.trim();
    const rawAmount = cells[amount]?.trim();
    const unit = (currency == null ? 'SEK' : cells[currency]?.trim()) || '';
    if (!ref || !/^[A-Z]{3}$/.test(unit)) fail('FINANCE_TABLE_ROW_INVALID', index + 1);
    if (!/^-?\d{1,16}([.,]\d{1,2})?$/.test(rawAmount)) fail('FINANCE_TABLE_AMOUNT_INVALID', index + 1);
    const sign = rawAmount.startsWith('-') ? -1n : 1n;
    const [whole, fraction = ''] = rawAmount.replace(/^-/, '').split(/[.,]/);
    rows.push(Object.freeze({
      ref,
      amount: (sign * BigInt(whole + fraction.padEnd(2, '0'))).toString(),
      currency: unit,
      date: date == null ? null : (cells[date]?.trim() || null),
      text: text == null ? null : (cells[text]?.trim() || null),
      line: index + 1
    }));
  }
  return Object.freeze({
    schema: 'nyaninja/finance-table/v1',
    delimiter,
    currencyAssumed: currency == null,
    rowCount: rows.length,
    rows: Object.freeze(rows)
  });
}

export function matchFinanceTables(left, right) {
  const groups = new Map();
  for (const [side, table] of [['left', left], ['right', right]]) {
    for (const row of table.rows) {
      if (!groups.has(row.ref)) groups.set(row.ref, { left: [], right: [] });
      groups.get(row.ref)[side].push(row);
    }
  }
  const exceptions = [];
  let matched = 0;
  for (const [ref, pair] of groups) {
    const reason = pair.left.length > 1 || pair.right.length > 1 ? 'duplicate_reference'
      : pair.left.length === 0 ? 'missing_left'
      : pair.right.length === 0 ? 'missing_right'
      : pair.left[0].currency !== pair.right[0].currency ? 'currency_mismatch'
      : pair.left[0].amount !== pair.right[0].amount ? 'amount_mismatch'
      : null;
    if (!reason) { matched++; continue; }
    exceptions.push(Object.freeze({
      ref,
      reason,
      leftLines: pair.left.map(row => row.line),
      rightLines: pair.right.map(row => row.line),
      leftAmount: pair.left[0]?.amount ?? null,
      rightAmount: pair.right[0]?.amount ?? null,
      currency: pair.left[0]?.currency ?? pair.right[0]?.currency ?? null
    }));
  }
  exceptions.sort((a, b) => a.ref.localeCompare(b.ref));
  return Object.freeze({ matched, exceptionCount: exceptions.length, exceptions: Object.freeze(exceptions) });
}
