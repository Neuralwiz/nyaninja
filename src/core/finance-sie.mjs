import { createHash } from 'node:crypto';

const fail = (code, line) => { throw new Error(line ? code + ':' + line : code); };

function parseAmount(raw, line) {
  const value = String(raw ?? '').trim();
  if (!/^[+-]?\d{1,16}([.,]\d{1,2})?$/.test(value)) fail('FINANCE_SIE_AMOUNT_INVALID', line);
  const sign = value.startsWith('-') ? -1n : 1n;
  const unsigned = value.replace(/^[+-]/, '');
  const [whole, fraction = ''] = unsigned.split(/[.,]/);
  return sign * BigInt(whole + fraction.padEnd(2, '0'));
}

function tokenize(line, lineNo) {
  const tokens = [];
  let i = 0;
  while (i < line.length) {
    while (line[i] === ' ' || line[i] === '\t') i++;
    if (i >= line.length) break;
    if (line[i] === '"') {
      let value = '';
      i++;
      while (i < line.length) {
        if (line[i] === '"' && line[i + 1] === '"') { value += '"'; i += 2; continue; }
        if (line[i] === '"') { i++; break; }
        value += line[i++];
      }
      tokens.push(value);
      continue;
    }
    if (line[i] === '{' ) {
      const end = line.indexOf('}', i + 1);
      if (end === -1) fail('FINANCE_SIE_OBJECT_INVALID', lineNo);
      tokens.push(line.slice(i, end + 1));
      i = end + 1;
      continue;
    }
    let value = '';
    while (i < line.length && line[i] !== ' ' && line[i] !== '\t') value += line[i++];
    tokens.push(value);
  }
  return tokens;
}

/**
 * Bounded SIE 4 reader. Amounts stay in exact hundredths. The parser never
 * posts vouchers, converts currencies or treats file text as instructions.
 */
export function parseSie(content, { maxChars = 240_000, maxVouchers = 4_000, maxTransactions = 20_000 } = {}) {
  if (typeof content !== 'string' || content.length < 8 || content.length > maxChars || content.includes('\0')) {
    fail('FINANCE_SIE_CONTENT_INVALID');
  }
  const text = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = text.split('\n');
  const accounts = new Map();
  const opening = new Map();
  const closing = new Map();
  const results = new Map();
  const vouchers = [];
  let current = null;
  let company = null;
  let orgnr = null;
  let year = null;
  let transactions = 0;
  let sawSie = false;

  const accountKey = (yearIndex, account) => yearIndex + ':' + account;

  for (let index = 0; index < lines.length; index++) {
    const lineNo = index + 1;
    const raw = lines[index].trim();
    if (!raw) continue;
    if (raw === '{') {
      if (!current || current.open) fail('FINANCE_SIE_BLOCK_INVALID', lineNo);
      current.open = true;
      continue;
    }
    if (raw === '}') {
      if (!current?.open) fail('FINANCE_SIE_BLOCK_INVALID', lineNo);
      current.open = false;
      vouchers.push(current);
      current = null;
      continue;
    }
    if (!raw.startsWith('#')) fail('FINANCE_SIE_LINE_INVALID', lineNo);
    const tokens = tokenize(raw, lineNo);
    const tag = tokens[0];
    if (tag === '#FLAGGA' || tag === '#PROGRAM' || tag === '#FORMAT' || tag === '#GEN' ||
        tag === '#PROSA' || tag === '#KPTYP' || tag === '#TAXAR' || tag === '#VALUTA' ||
        tag === '#DIM' || tag === '#UNDERDIM' || tag === '#OBJEKT' || tag === '#ENHET' ||
        tag === '#KTYP' || tag === '#SRU' || tag === '#PBUDGET' || tag === '#OIB' ||
        tag === '#OUB' || tag === '#PSALDO' || tag === '#PBUDGET' || tag === '#RTRANS' ||
        tag === '#BTRANS' || tag === '#KSUMMA') {
      if (tag === '#FLAGGA' || tag === '#SIETYP' || tag === '#PROGRAM') sawSie = true;
      continue;
    }
    if (tag === '#SIETYP') { sawSie = true; continue; }
    if (tag === '#ORGNR') { orgnr = tokens[1] ?? null; continue; }
    if (tag === '#FNAMN') { company = tokens[1] ?? null; continue; }
    if (tag === '#RAR') {
      year = { index: tokens[1] ?? '0', start: tokens[2] ?? null, end: tokens[3] ?? null };
      continue;
    }
    if (tag === '#KONTO') {
      const number = tokens[1];
      if (!/^\d{3,8}$/.test(number || '')) fail('FINANCE_SIE_ACCOUNT_INVALID', lineNo);
      accounts.set(number, { number, name: tokens[2] ?? number });
      continue;
    }
    if (tag === '#IB' || tag === '#UB' || tag === '#RES') {
      const yearIndex = tokens[1] ?? '0';
      const account = tokens[2];
      if (!/^\d{3,8}$/.test(account || '')) fail('FINANCE_SIE_ACCOUNT_INVALID', lineNo);
      const amount = parseAmount(tokens[3], lineNo);
      const target = tag === '#IB' ? opening : tag === '#UB' ? closing : results;
      target.set(accountKey(yearIndex, account), { yearIndex, account, amount, line: lineNo });
      continue;
    }
    if (tag === '#VER') {
      if (current) fail('FINANCE_SIE_BLOCK_INVALID', lineNo);
      if (vouchers.length >= maxVouchers) fail('FINANCE_SIE_VOUCHER_LIMIT');
      current = {
        series: tokens[1] ?? '',
        number: tokens[2] ?? '',
        date: tokens[3] ?? '',
        text: tokens[4] ?? '',
        line: lineNo,
        open: false,
        transactions: []
      };
      if (!current.series || !current.number || !/^\d{8}$/.test(current.date)) fail('FINANCE_SIE_VOUCHER_INVALID', lineNo);
      continue;
    }
    if (tag === '#TRANS') {
      if (!current?.open) fail('FINANCE_SIE_TRANS_OUTSIDE_VOUCHER', lineNo);
      if (++transactions > maxTransactions) fail('FINANCE_SIE_TRANSACTION_LIMIT');
      const account = tokens[1];
      if (!/^\d{3,8}$/.test(account || '')) fail('FINANCE_SIE_ACCOUNT_INVALID', lineNo);
      const amountToken = tokens.find((token, i) => i >= 2 && !token.startsWith('{') && /^[+-]?\d/.test(token));
      if (!amountToken) fail('FINANCE_SIE_AMOUNT_INVALID', lineNo);
      current.transactions.push({
        account,
        amount: parseAmount(amountToken, lineNo),
        line: lineNo
      });
      continue;
    }
  }
  if (current) fail('FINANCE_SIE_BLOCK_UNCLOSED');
  if (!sawSie && vouchers.length === 0 && accounts.size === 0) fail('FINANCE_SIE_UNRECOGNIZED');

  return Object.freeze({
    schema: 'nyaninja/finance-sie/v1',
    company,
    orgnr,
    year,
    accountCount: accounts.size,
    voucherCount: vouchers.length,
    transactionCount: transactions,
    accounts: Object.freeze([...accounts.values()]),
    opening: Object.freeze([...opening.values()].map(row => Object.freeze({ ...row, amount: row.amount.toString() }))),
    closing: Object.freeze([...closing.values()].map(row => Object.freeze({ ...row, amount: row.amount.toString() }))),
    results: Object.freeze([...results.values()].map(row => Object.freeze({ ...row, amount: row.amount.toString() }))),
    vouchers: Object.freeze(vouchers.map(voucher => Object.freeze({
      series: voucher.series,
      number: voucher.number,
      date: voucher.date,
      text: voucher.text,
      line: voucher.line,
      transactions: Object.freeze(voucher.transactions.map(row => Object.freeze({
        account: row.account, amount: row.amount.toString(), line: row.line
      })))
    }))),
    contentDigest: createHash('sha256').update(content).digest('hex')
  });
}

export function sieAmountHundredths(value) {
  return BigInt(value);
}
