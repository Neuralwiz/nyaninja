import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { parseSie } from './finance-sie.mjs';
import { matchFinanceTables, parseFinanceTable } from './finance-table.mjs';

const DIGEST = /^[a-f0-9]{64}$/;
const VAT_OUT = /^261\d$/;
const VAT_IN = /^264\d$/;
const PAYROLL = /^7\d{3}$/;
const BANK = /^(19[1-9]\d)$/;

const digestOf = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const money = hundredths => {
  const value = BigInt(hundredths);
  const sign = value < 0n ? '-' : '';
  const abs = value < 0n ? -value : value;
  return sign + (abs / 100n).toString() + ',' + (abs % 100n).toString().padStart(2, '0');
};

function finding(partial) {
  return Object.freeze({
    id: partial.id,
    specialist: partial.specialist,
    severity: partial.severity,
    title: partial.title,
    detail: partial.detail,
    amountHundredths: partial.amountHundredths ?? null,
    amountLabel: partial.amountHundredths == null ? null : money(partial.amountHundredths) + ' kr',
    sourcePath: partial.sourcePath ?? null,
    sourceSha256: partial.sourceSha256 ?? null,
    lines: Object.freeze([...(partial.lines ?? [])]),
    status: partial.status ?? 'observed'
  });
}

export function classifyFinanceSource(path, content = '') {
  const lower = String(path || '').toLowerCase();
  if (/\.(se|si|sie)$/.test(lower) || /^#FLAGGA\b/m.test(content) || /^#SIETYP\b/m.test(content)) return 'sie';
  if (/(^|\/)bank[^/]*\.(csv|txt)$/.test(lower)) return 'bank';
  if (/(^|\/)(ledger|huvudbok|bokforing|bokföring)[^/]*\.(csv|txt)$/.test(lower)) return 'ledger';
  if (/(^|\/)(receipts?|kvitton?|underlag)[^/]*\.(csv|txt)$/.test(lower)) return 'receipts';
  if (/(^|\/)(invoice|faktur)[^/]*\.(csv|txt)$/.test(lower)) return 'invoices';
  if (/(^|\/)(payroll|lon|lön)[^/]*\.(csv|txt)$/.test(lower)) return 'payroll';
  if (lower.startsWith('data/finance/') && /\.(csv|txt)$/.test(lower)) return 'table';
  return null;
}

function voucherBalance(voucher) {
  return voucher.transactions.reduce((sum, row) => sum + BigInt(row.amount), 0n);
}

function reviewSie(source, parsed) {
  const findings = [];
  const seen = new Map();
  let unbalanced = 0;
  let transactions = parsed.transactionCount;
  const movements = new Map();
  let vatOut = 0n, vatIn = 0n, payroll = 0n, bankMove = 0n;
  const accounts = new Set(parsed.accounts.map(account => account.number));

  for (const voucher of parsed.vouchers) {
    const key = voucher.series + ':' + voucher.number;
    if (seen.has(key)) {
      findings.push(finding({
        id: 'dup-' + key, specialist: 'audit', severity: 'high',
        title: 'Dubblettverifikation ' + voucher.series + voucher.number,
        detail: 'Samma serie och nummer förekommer mer än en gång. Det kan vara en dubbelbokning och måste granskas mot underlaget.',
        sourcePath: source.path, sourceSha256: source.sha256, lines: [seen.get(key), voucher.line]
      }));
    } else seen.set(key, voucher.line);

    const balance = voucherBalance(voucher);
    if (balance !== 0n) {
      unbalanced++;
      findings.push(finding({
        id: 'unbalanced-' + key, specialist: 'accounting', severity: 'high',
        title: 'Obalanserad verifikation ' + voucher.series + voucher.number,
        detail: 'Debet och kredit summerar inte till noll. Differensen är ' + money(balance) + ' kr.',
        amountHundredths: balance.toString(),
        sourcePath: source.path, sourceSha256: source.sha256,
        lines: [voucher.line, ...voucher.transactions.map(row => row.line)]
      }));
    }

    const texts = voucher.text + ' ' + voucher.transactions.map(row => row.account).join(' ');
    const twins = parsed.vouchers.filter(other => other !== voucher && other.date === voucher.date && other.text === voucher.text &&
      voucherBalance(other) === 0n && voucherBalance(voucher) === 0n &&
      other.transactions.map(row => row.account + ':' + row.amount).sort().join('|') ===
      voucher.transactions.map(row => row.account + ':' + row.amount).sort().join('|'));
    if (twins.length && voucher.number < twins[0].number) {
      findings.push(finding({
        id: 'near-dup-' + key, specialist: 'audit', severity: 'high',
        title: 'Möjlig dubbelbokförd affärshändelse',
        detail: 'Två balanserade verifikationer har samma datum, text och belopp: ' + voucher.text + '.',
        amountHundredths: voucher.transactions.find(row => BigInt(row.amount) < 0n)?.amount?.replace('-', '') ?? null,
        sourcePath: source.path, sourceSha256: source.sha256, lines: [voucher.line, twins[0].line]
      }));
    }

    for (const row of voucher.transactions) {
      if (accounts.size && !accounts.has(row.account)) {
        findings.push(finding({
          id: 'unknown-account-' + row.line, specialist: 'accounting', severity: 'medium',
          title: 'Transaktion mot okänt konto ' + row.account,
          detail: 'Kontot saknas i SIE-filens kontoplan.',
          amountHundredths: row.amount, sourcePath: source.path, sourceSha256: source.sha256, lines: [row.line]
        }));
      }
      const amount = BigInt(row.amount);
      movements.set(row.account, (movements.get(row.account) ?? 0n) + amount);
      if (VAT_OUT.test(row.account)) vatOut += amount;
      if (VAT_IN.test(row.account)) vatIn += amount;
      if (PAYROLL.test(row.account)) payroll += amount;
      if (BANK.test(row.account)) bankMove += amount;
    }
    void texts;
  }

  for (const close of parsed.closing.filter(row => row.yearIndex === '0')) {
    const open = parsed.opening.find(row => row.yearIndex === '0' && row.account === close.account);
    if (!open) continue;
    const expected = BigInt(open.amount) + (movements.get(close.account) ?? 0n);
    if (expected !== BigInt(close.amount)) {
      findings.push(finding({
        id: 'ub-' + close.account, specialist: 'accounting', severity: 'high',
        title: 'Utgående saldo stämmer inte för konto ' + close.account,
        detail: 'Ingående saldo plus periodens rörelser blir ' + money(expected) + ' kr, men UB är ' + money(close.amount) + ' kr.',
        amountHundredths: (BigInt(close.amount) - expected).toString(),
        sourcePath: source.path, sourceSha256: source.sha256, lines: [close.line]
      }));
    }
  }

  return {
    findings,
    stats: {
      vouchers: parsed.voucherCount,
      transactions,
      unbalanced,
      vatOutHundredths: vatOut.toString(),
      vatInHundredths: vatIn.toString(),
      payrollHundredths: payroll.toString(),
      bankMovementHundredths: bankMove.toString(),
      company: parsed.company,
      orgnr: parsed.orgnr,
      year: parsed.year
    }
  };
}

function specialistState({ id, role, purpose, ready, working, findings, blockedReason }) {
  const owned = findings.filter(item => item.specialist === id);
  const status = blockedReason ? 'blocked' : working ? 'working' : owned.length ? 'attention' : ready ? 'ready' : 'waiting';
  return Object.freeze({
    id, role, purpose, status,
    findingCount: owned.length,
    blockedReason: blockedReason ?? null,
    lastFinding: owned[0]?.title ?? null
  });
}

/**
 * Read-only financial review over digest-bound workspace sources.
 * Observations are not postings, tax decisions, payroll approvals or sent mail.
 */
export function reviewFinanceSources({ sources, workspaceRevision = null, reviewedAt = new Date().toISOString() } = {}) {
  if (!Array.isArray(sources) || sources.length > 24) throw new Error('FINANCE_SOURCES_INVALID');
  const accepted = [];
  const findings = [];
  const coverage = [];
  let sieStats = null;
  const tables = {};

  for (const source of sources) {
    if (!source || typeof source.path !== 'string' || !DIGEST.test(source.sha256 || '') || typeof source.content !== 'string') {
      throw new Error('FINANCE_SOURCE_INVALID');
    }
    const actual = createHash('sha256').update(source.content).digest('hex');
    if (actual !== source.sha256) throw new Error('FINANCE_SOURCE_STALE');
    const kind = source.kind || classifyFinanceSource(source.path, source.content);
    if (!kind) {
      coverage.push({ path: source.path, kind: null, status: 'ignored' });
      continue;
    }
    try {
      if (kind === 'sie') {
        const parsed = parseSie(source.content);
        const reviewed = reviewSie(source, parsed);
        findings.push(...reviewed.findings);
        sieStats = reviewed.stats;
        accepted.push({ path: source.path, sha256: source.sha256, kind, records: parsed.transactionCount });
      } else {
        const table = parseFinanceTable(source.content);
        tables[kind] = { source, table };
        accepted.push({ path: source.path, sha256: source.sha256, kind, records: table.rowCount, currencyAssumed: table.currencyAssumed });
        if (table.currencyAssumed) {
          findings.push(finding({
            id: 'currency-' + source.path, specialist: 'audit', severity: 'low',
            title: 'Valuta saknas i ' + source.path,
            detail: 'Kolumnen valuta saknas. Genomgången antar SEK och markerar antagandet.',
            sourcePath: source.path, sourceSha256: source.sha256, status: 'assumed'
          }));
        }
        const seen = new Map();
        for (const row of table.rows) {
          if (seen.has(row.ref)) {
            findings.push(finding({
              id: 'table-dup-' + source.path + '-' + row.ref, specialist: 'audit', severity: 'medium',
              title: 'Dubblettreferens ' + row.ref,
              detail: 'Samma referens förekommer flera gånger i ' + source.path + '.',
              sourcePath: source.path, sourceSha256: source.sha256, lines: [seen.get(row.ref), row.line]
            }));
          } else seen.set(row.ref, row.line);
        }
      }
      coverage.push({ path: source.path, kind, status: 'reviewed' });
    } catch (error) {
      const code = typeof error?.message === 'string' ? error.message : 'FINANCE_SOURCE_UNREADABLE';
      coverage.push({ path: source.path, kind, status: 'unreadable', reason: code });
      findings.push(finding({
        id: 'unreadable-' + source.path, specialist: 'audit', severity: 'medium',
        title: 'Underlaget kunde inte läsas',
        detail: source.path + ' stoppades av den deterministiska läsaren (' + code + ').',
        sourcePath: source.path, sourceSha256: source.sha256, status: 'unknown'
      }));
    }
  }

  let bankMatch = null;
  if (tables.bank && tables.ledger) {
    bankMatch = matchFinanceTables(tables.ledger.table, tables.bank.table);
    for (const item of bankMatch.exceptions) {
      const delta = item.leftAmount != null && item.rightAmount != null
        ? (BigInt(item.rightAmount) - BigInt(item.leftAmount)).toString()
        : (item.rightAmount ?? item.leftAmount);
      findings.push(finding({
        id: 'bank-' + item.ref, specialist: 'accounting', severity: 'high',
        title: item.reason === 'missing_left' ? 'Bankrad saknas i bokföringen' : item.reason === 'missing_right' ? 'Bokföringsrad saknas på banken' : 'Avvikelse vid bankavstämning',
        detail: 'Referens ' + item.ref + ': ' + ({
          duplicate_reference: 'samma referens finns flera gånger',
          missing_left: 'raden finns på banken men saknas i bokföringen',
          missing_right: 'raden finns i bokföringen men saknas på banken',
          currency_mismatch: 'valutorna skiljer sig',
          amount_mismatch: 'beloppen skiljer sig'
        }[item.reason] ?? item.reason) + '.',
        amountHundredths: delta, sourcePath: tables.bank.source.path, sourceSha256: tables.bank.source.sha256,
        lines: [...item.leftLines, ...item.rightLines]
      }));
    }
  } else {
    coverage.push({ path: null, kind: 'bank_reconciliation', status: tables.bank || tables.ledger ? 'incomplete' : 'not_run' });
  }

  if (tables.invoices && tables.receipts) {
    const missing = tables.invoices.table.rows.filter(row => !tables.receipts.table.rows.some(receipt => receipt.ref === row.ref));
    for (const row of missing.slice(0, 20)) {
      findings.push(finding({
        id: 'missing-receipt-' + row.ref, specialist: 'client', severity: 'medium',
        title: 'Saknat underlag för ' + row.ref,
        detail: 'Fakturan finns i underlaget men saknar matchande kvitto eller verifikation.',
        amountHundredths: row.amount, sourcePath: tables.invoices.source.path, sourceSha256: tables.invoices.source.sha256, lines: [row.line]
      }));
    }
  }

  const invoiceLike = findings.filter(item => item.id.startsWith('near-dup-') || item.id.startsWith('dup-'));
  const drafts = [];
  if (invoiceLike.length) {
    drafts.push(Object.freeze({
      id: 'draft-duplicate',
      status: 'draft_only',
      subject: 'Underlag behövs för möjlig dubbelbokning',
      body: 'Hej,\n\nVi har sett en möjlig dubbelbokförd affärshändelse i det inlästa underlaget. Kan ni skicka fakturan och eventuell kreditfaktura så att vi kan stämma av innan något ändras?\n\nVänliga hälsningar'
    }));
  }
  if (bankMatch?.exceptionCount) {
    drafts.push(Object.freeze({
      id: 'draft-bank',
      status: 'draft_only',
      subject: 'Komplettering till bankavstämningen',
      body: 'Hej,\n\nBankavstämningen visar rader som saknas eller skiljer sig mot bokföringen. Kan ni skicka kontoutdrag och eventuella kvitton för de öppna posterna?\n\nVänliga hälsningar'
    }));
  }

  const hasSie = accepted.some(item => item.kind === 'sie');
  const hasPayrollFile = accepted.some(item => item.kind === 'payroll');
  const payrollObserved = sieStats && BigInt(sieStats.payrollHundredths) !== 0n;
  const specialists = Object.freeze([
    specialistState({ id: 'accounting', role: 'Redovisning', purpose: 'Läser verifikationer och föreslår vad som behöver rättas.', ready: hasSie || Boolean(tables.ledger), working: false, findings, blockedReason: hasSie || tables.ledger ? null : 'SIE-fil eller huvudbok saknas.' }),
    specialistState({ id: 'audit', role: 'Granskning', purpose: 'Letar dubbletter, obalanser och ofullständiga underlag.', ready: accepted.length > 0, working: false, findings, blockedReason: accepted.length ? null : 'Inga läsbara ekonomiunderlag finns i projektet.' }),
    specialistState({ id: 'tax', role: 'Moms', purpose: 'Summerar momskonton. Ingen deklaration lämnas.', ready: Boolean(sieStats), working: false, findings, blockedReason: sieStats ? null : 'SIE-fil med momskonton saknas.' }),
    specialistState({ id: 'payroll', role: 'Lön', purpose: 'Observerar lönekonton och avvikelser i löneunderlag.', ready: hasPayrollFile || payrollObserved, working: false, findings, blockedReason: hasPayrollFile || payrollObserved ? null : 'Löneunderlag eller lönekonton saknas.' }),
    specialistState({ id: 'analyst', role: 'Analys', purpose: 'Sammanställer periodens rörelser utan prognoslöften.', ready: Boolean(sieStats) || Boolean(tables.ledger), working: false, findings, blockedReason: sieStats || tables.ledger ? null : 'Periodunderlag saknas.' }),
    specialistState({ id: 'client', role: 'Kundkontakt', purpose: 'Förbereder utkast. Inga mejl skickas.', ready: drafts.length > 0 || findings.length > 0, working: false, findings, blockedReason: null })
  ]);

  const attention = findings.filter(item => item.severity === 'high' || item.severity === 'medium').slice(0, 12);
  const review = {
    schema: 'nyaninja/finance-review/v1',
    mode: 'read_only',
    posted: false,
    reviewedAt,
    workspaceRevision,
    sources: accepted,
    coverage,
    metrics: {
      transactionsReviewed: (sieStats?.transactions ?? 0) + accepted.filter(item => item.kind !== 'sie').reduce((sum, item) => sum + item.records, 0),
      findings: findings.length,
      attention: attention.length,
      vouchers: sieStats?.vouchers ?? 0,
      bankMatched: bankMatch?.matched ?? 0,
      bankExceptions: bankMatch?.exceptionCount ?? 0,
      drafts: drafts.length,
      vatOutHundredths: sieStats?.vatOutHundredths ?? null,
      vatInHundredths: sieStats?.vatInHundredths ?? null,
      payrollHundredths: sieStats?.payrollHundredths ?? null
    },
    company: sieStats ? { name: sieStats.company, orgnr: sieStats.orgnr, year: sieStats.year } : null,
    findings: findings.slice(0, 40),
    attention,
    drafts,
    specialists,
    limits: [
      'Genomgången är skrivskyddad och ändrar inga bokföringsposter.',
      'Belopp räknas deterministiskt från de hashade underlagen.',
      'Momssummor är observationer, inte en färdig deklaration.',
      'Projektarbetsytan är inte ett sekretessklassat redovisningsarkiv.'
    ]
  };
  const reviewDigest = digestOf({ ...review, reviewedAt: undefined });
  return Object.freeze({ ...review, reviewDigest, findings: Object.freeze(review.findings), attention: Object.freeze(review.attention) });
}

export function financeWatchDue({ watch, lastReviewedAt, now = Date.now() } = {}) {
  if (!watch?.enabled) return false;
  const interval = Number.isSafeInteger(watch.intervalMs) ? watch.intervalMs : 900_000;
  if (!lastReviewedAt) return true;
  const previous = Date.parse(lastReviewedAt);
  return !Number.isFinite(previous) || now - previous >= interval;
}

export function nextFinanceAlarmAt({ watch, lastReviewedAt, now = Date.now() } = {}) {
  if (!watch?.enabled) return null;
  const interval = Number.isSafeInteger(watch.intervalMs) ? watch.intervalMs : 900_000;
  const previous = Date.parse(lastReviewedAt ?? '');
  const due = Number.isFinite(previous) ? previous + interval : now + 1_000;
  return Math.max(now + 1_000, due);
}
