/** Synthetic, labelled example sources. Not client data and not a certified ledger. */
export const FINANCE_SYNTHETIC_SOURCES = Object.freeze([
  Object.freeze({
    path: 'data/finance/exempel.se',
    kind: 'sie',
    content: [
      '#FLAGGA 0',
      '#PROGRAM "NyaNinja" "1.0"',
      '#FORMAT PC8',
      '#GEN 20261130',
      '#SIETYP 4',
      '#ORGNR 559999-0001',
      '#FNAMN "Exempelbolaget AB"',
      '#RAR 0 20260101 20261231',
      '#KONTO 1510 "Kundfordringar"',
      '#KONTO 1930 "Företagskonto"',
      '#KONTO 2440 "Leverantörsskulder"',
      '#KONTO 2611 "Utgående moms 25%"',
      '#KONTO 2641 "Ingående moms"',
      '#KONTO 3010 "Försäljning"',
      '#KONTO 4010 "Inköp"',
      '#KONTO 7010 "Löner"',
      '#IB 0 1930 100000.00',
      '#UB 0 1930 118680.00',
      '#RES 0 3010 -40000.00',
      '#VER A 1 20261102 "Kundbetalning"',
      '{',
      '#TRANS 1930 {} 25000.00',
      '#TRANS 1510 {} -25000.00',
      '}',
      '#VER A 2 20261108 "Leverantörsfaktura 4412"',
      '{',
      '#TRANS 4010 {} 15000.00',
      '#TRANS 2641 {} 3750.00',
      '#TRANS 2440 {} -18750.00',
      '}',
      '#VER A 3 20261108 "Leverantörsfaktura 4412"',
      '{',
      '#TRANS 4010 {} 15000.00',
      '#TRANS 2641 {} 3750.00',
      '#TRANS 2440 {} -18750.00',
      '}',
      '#VER A 4 20261118 "Bankavgift utan balans"',
      '{',
      '#TRANS 6570 {} 120.00',
      '#TRANS 1930 {} -80.00',
      '}',
      '#VER A 5 20261125 "Löneutbetalning"',
      '{',
      '#TRANS 7010 {} 32000.00',
      '#TRANS 1930 {} -32000.00',
      '}',
      ''
    ].join('\n')
  }),
  Object.freeze({
    path: 'data/finance/bank.csv',
    kind: 'bank',
    content: [
      'referens;datum;text;belopp;valuta',
      'B1;2026-11-02;Kundbetalning;25000,00;SEK',
      'B2;2026-11-18;Bankavgift;-80,00;SEK',
      'B3;2026-11-25;Lön;-32000,00;SEK',
      'B4;2026-11-28;Okänd dragning;-4320,00;SEK',
      ''
    ].join('\n')
  }),
  Object.freeze({
    path: 'data/finance/ledger.csv',
    kind: 'ledger',
    content: [
      'referens;datum;text;belopp;valuta',
      'B1;2026-11-02;Kundbetalning;25000,00;SEK',
      'B2;2026-11-18;Bankavgift;-80,00;SEK',
      'B3;2026-11-25;Lön;-32000,00;SEK',
      ''
    ].join('\n')
  }),
  Object.freeze({
    path: 'data/finance/receipts.csv',
    kind: 'receipts',
    content: [
      'referens;datum;text;belopp;valuta',
      '4412;2026-11-08;Leverantörsfaktura;18750,00;SEK',
      ''
    ].join('\n')
  })
]);
