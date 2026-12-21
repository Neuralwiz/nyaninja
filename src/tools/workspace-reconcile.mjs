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

async function readRows(project, spec, side) {
  const { path, sha256, delimiter, reference, amount, currency } = spec;
  const fail = (code, line) => { throw new Error(code + ':' + side + (line ? ':' + line : '')); };
  const file = await project.readWorkspaceFile({ path, offset: 0, maxChars: 24000 });
  if (typeof file?.content !== 'string' || file.nextOffset != null || file.content.length > 24000)
    fail('INCOMPLETE_SOURCE');
  if (file.sha256 !== sha256 || createHash('sha256').update(file.content).digest('hex') !== sha256)
    fail('STALE_SOURCE');
  const lines = file.content.replace(/^\uFEFF/, '').replace(/\r?\n$/, '').split(/\r?\n/);
  if (lines.length < 2 || /["\r]/.test(lines.join('\n'))) fail('EXPECTED_UNQUOTED_TABLE');
  const headers = lines.shift().split(delimiter);
  const fields = [reference, amount, currency];
  if (new Set(headers).size !== headers.length || new Set(fields).size !== 3 ||
      fields.some(key => !headers.includes(key))) fail('AMBIGUOUS_COLUMNS');
  const indices = fields.map(key => headers.indexOf(key));
  return lines.map((line, index) => {
    const cells = line.split(delimiter);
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
    name: 'workspace_reconcile', version: '1.0.0', risk: 'read',
    capabilities: ['workspace.read'], effects: ['workspace.read'], concurrency: 'parallel',
    description: 'Reconcile two existing independent workspace tables for bookkeeping (bokföring, avstämning), e.g. bank vs ledger. Use current SHA-256 and exact column names per source. Unquoted delimited text up to 24000 chars each, unique reference, uppercase currency code, signed amounts in same direction with up to two decimals. Returns candidate matches and exception line numbers only. Never posts or certifies accounts.',
    inputSchema: { type: 'object', properties: { left: source, right: source },
      required: ['left', 'right'], additionalProperties: false },
    async execute({ left, right }) {
      if (left.path === right.path || left.sha256 === right.sha256) throw new Error('DISTINCT_SOURCES_REQUIRED');
      const groups = new Map();
      const totals = new Map();
      for (const [side, spec] of Object.entries({ left, right })) {
        for (const item of await readRows(project, spec, side)) {
          if (!groups.has(item.ref)) groups.set(item.ref, { left: [], right: [] });
          groups.get(item.ref)[side].push(item);
          if (!totals.has(item.unit)) totals.set(item.unit, { left: 0n, right: 0n });
          totals.get(item.unit)[side] += item.cents;
        }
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
        candidates, exceptionCount: exceptions.length, exceptions: exceptions.slice(0, 40),
        truncated: exceptions.length > 40,
        totals: Array.from(totals, ([currency, sums]) => ({
          currency, leftHundredths: String(sums.left), rightHundredths: String(sums.right),
          differenceHundredths: String(sums.left - sums.right)
        }))
      };
    }
  };
}
