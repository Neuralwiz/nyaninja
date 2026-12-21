import { createHash } from 'node:crypto';

const field = { type: 'string', minLength: 1, maxLength: 120 };
const source = {
  type: 'object', additionalProperties: false,
  properties: {
    path: { type: 'string', minLength: 1, maxLength: 240 },
    sha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    delimiter: { type: 'string', enum: [';', ',', '\t'] },
    reference: field, amount: field, currency: field
  },
  required: ['path', 'sha256', 'delimiter', 'reference', 'amount', 'currency']
};

// Quoted separators and escaped quotes are supported. Reject multiline cells
// to keep physical evidence line numbers unambiguous.
function parseLine(line, delimiter, fail, row) {
  const values = [];
  let value = '', quoted = false, closed = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quoted) {
      if (char !== '"') value += char;
      else if (line[i + 1] === '"') { value += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (char === delimiter) {
      values.push(value);
      value = '';
      closed = false;
    } else if (closed) fail('INVALID_QUOTING', row);
    else if (char !== '"') value += char;
    else if (value) fail('INVALID_QUOTING', row);
    else quoted = true;
  }
  if (quoted) fail('INVALID_QUOTING', row);
  return [...values, value];
}

async function readRows(project, spec, side) {
  const { path, sha256, delimiter, reference, amount, currency } = spec;
  const fail = (code, line) => { throw new Error(code + ':' + side + (line ? ':' + line : '')); };
  const file = await project.readWorkspaceFile({ path, offset: 0, maxChars: 24000 });
  if (typeof file?.content !== 'string' || file.nextOffset != null || file.content.length > 24000)
    fail('INCOMPLETE_SOURCE');
  if (file.sha256 !== sha256 || createHash('sha256').update(file.content).digest('hex') !== sha256)
    fail('STALE_SOURCE');
  const lines = file.content.replace(/^\uFEFF/, '').replace(/\r?\n$/, '').split(/\r?\n/);
  if (lines.length < 2 || /\r/.test(lines.join('\n'))) fail('EXPECTED_TABLE');
  const headers = parseLine(lines.shift(), delimiter, fail, 1);
  const fields = [reference, amount, currency];
  if (new Set(headers).size !== headers.length || new Set(fields).size !== 3 ||
      fields.some(key => !headers.includes(key))) fail('AMBIGUOUS_COLUMNS');
  const indices = fields.map(key => headers.indexOf(key));
  return lines.map((line, index) => {
    const cells = parseLine(line, delimiter, fail, index + 2);
    const [ref, value, unit] = indices.map(i => cells[i]);
    const row = index + 2;
    if (cells.length !== headers.length || !ref || ref !== ref.trim() || !/^[A-Z]{3}$/.test(unit ?? ''))
      fail('INVALID_ROW', row);
    // Signed exact hundredths, no implicit rounding, FX or grouping separators.
    if (!/^-?\d{1,20}([.,]\d{1,2})?$/.test(value)) fail('INVALID_AMOUNT', row);
    const [whole, fraction = ''] = value.split(/[.,]/);
    const cents = BigInt(whole + fraction.padEnd(2, '0'));
    return { ref, unit, cents, row };
  });
}

export function createWorkspaceReconcileTool(project) {
  return {
    name: 'workspace_reconcile', version: '1.1.0', risk: 'read',
    capabilities: ['workspace.read'], effects: ['workspace.read'], concurrency: 'parallel',
    description: 'Reconcile two existing independent workspace tables for bookkeeping (bokföring, avstämning), e.g. bank vs ledger. Use current SHA-256 and exact column names per source. CSV or delimited text, one record per line, up to 24000 chars each, unique reference, uppercase currency code, signed amounts in same direction with up to two decimals. Default is one-to-one matching. For recurring costs (återkommande kostnader, leverantörer), use mode=periods, map reference to supplier ID, left=earlier and right=later comparable period. Returns grouped changes, not proof of recurrence. Follow nextOffset to inspect more groups. Never posts or certifies accounts.',
    inputSchema: { type: 'object', properties: { left: source, right: source, mode: { type: 'string', enum: ['match', 'periods'] }, offset: { type: 'integer', minimum: 0, maximum: 24000 } },
      required: ['left', 'right'], additionalProperties: false },
    async execute({ left, right, mode = 'match', offset = 0 }) {
      if (left.path === right.path || left.sha256 === right.sha256) throw new Error('DISTINCT_SOURCES_REQUIRED');
      const groups = new Map();
      const periods = mode === 'periods';
      const totals = new Map();
      for (const [side, spec] of Object.entries({ left, right })) {
        for (const item of await readRows(project, spec, side)) {
          const key = periods ? JSON.stringify([item.ref, item.unit]) : item.ref;
          if (!groups.has(key)) groups.set(key, { left: [], right: [] });
          groups.get(key)[side].push(item);
          if (!totals.has(item.unit)) totals.set(item.unit, { left: 0n, right: 0n });
          totals.get(item.unit)[side] += item.cents;
        }
      }
      if (periods) {
        const sum = rows => rows.reduce((total, row) => total + row.cents, 0n);
        const changes = Array.from(groups.values(), pair => {
          const earlier = sum(pair.left), later = sum(pair.right);
          return {
            currency: (pair.left[0] ?? pair.right[0]).unit,
            observed: !pair.left.length ? 'later_only' : !pair.right.length ? 'earlier_only' : 'both',
            earlierHundredths: String(earlier), laterHundredths: String(later),
            deltaHundredths: String(later - earlier),
            earlierCount: pair.left.length, laterCount: pair.right.length,
            earlierRows: pair.left.slice(0, 5).map(x => x.row), laterRows: pair.right.slice(0, 5).map(x => x.row)
          };
        });
        // Keep currencies separate. Surface the largest absolute changes within each.
        const magnitude = x => BigInt(x.deltaHundredths.replace('-', ''));
        changes.sort((a, b) => a.currency.localeCompare(b.currency) ||
          Number(magnitude(b) > magnitude(a)) - Number(magnitude(b) < magnitude(a)));
        return { scope: 'period_observations_only', sources: [left.sha256, right.sha256],
          groupCount: changes.length, changes: changes.slice(offset, offset + 12),
          nextOffset: offset + 12 < changes.length ? offset + 12 : null };
      }
      const exceptions = [];
      let candidates = 0;
      for (const pair of groups.values()) {
        const [a] = pair.left, [b] = pair.right;
        const reason = pair.left.length > 1 || pair.right.length > 1 ? 'duplicate_reference'
          : !a ? 'missing_left' : !b ? 'missing_right'
          : a.unit !== b.unit ? 'currency_mismatch' : a.cents !== b.cents ? 'amount_mismatch' : null;
        if (!reason) { candidates++; continue; }
        exceptions.push({ reason, left: pair.left.map(x => x.row), right: pair.right.map(x => x.row) });
      }
      return {
        scope: 'reference_currency_amount_only', sources: [left.sha256, right.sha256],
        candidates, exceptionCount: exceptions.length, exceptions: exceptions.slice(offset, offset + 40),
        truncated: exceptions.length > offset + 40,
        nextOffset: exceptions.length > offset + 40 ? offset + 40 : null,
        totals: Array.from(totals, ([currency, sums]) => ({
          currency, leftHundredths: String(sums.left), rightHundredths: String(sums.right),
          differenceHundredths: String(sums.left - sums.right)
        }))
      };
    }
  };
}
