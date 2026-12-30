import * as XLSX from '@e965/xlsx';
import { describe, expect, it } from 'vitest';
import { mapToActivities } from '../src/parser/mapper';
import {
  parseOperationsWorkbook,
  parseRenta4Workbooks,
  parseRenta4WorkbookSet,
} from '../src/parser/workbooks';

function workbookBytes(
  sheets: Array<[string, unknown[][]]>,
  bookType: 'xlsx' | 'biff8' = 'xlsx',
): ArrayBuffer {
  const workbook = XLSX.utils.book_new();
  for (const [name, rows] of sheets) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), name);
  }
  const bytes = XLSX.write(workbook, { type: 'array', bookType });
  if (bytes instanceof ArrayBuffer) return bytes;
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
}

function operationsWorkbook(): ArrayBuffer {
  return workbookBytes([
    [
      'Operaciones',
      [
        ['Report', '', '', ''],
        ['Fecha', 'Tipo operación', 'Participaciones', 'Importe bruto Div.', 'Importe bruto', 'Importe neto', 'Comisión.', 'Retención', 'Estado'],
        ['SAMPLE FUND ALPHA', '', '', '', '', ''],
        ['02/02/2026', 'T. ENTRADA (I) NUEVA', 2.5, 250, 250, 250, 0, 0, 'Validada'],
        ['03/02/2026', 'T. SALIDA (I) TOTAL', 1.25, 137.5, 137.5, 135, 0, 2.5, 'Validada'],
      ],
    ],
  ]);
}

function statementWorkbook(): ArrayBuffer {
  return workbookBytes([
    [
      'Saldo en Divisa',
      [
        ['Report'],
        ['Datos en Euros'],
        ['FECHA', 'CONCEPTO', 'MOVIMIENTOS', 'SALDO'],
        ['SALDO ANTERIOR', '', '', 0],
        ['01/02/2026', 'ASIENTO DE APERTURA', 50, 50],
        ['01/02/2026', 'TRANSF. RECIBIDA', 500, 500],
        ['02/02/2026', 'COMPRA DE SAMPLE FUND ALPHA (EUR)', -250, 250],
        ['04/02/2026', 'COMISION CUSTODIA IIC Q1', -3, 247],
        ['04/02/2026', 'IVA CUSTODIAS Q1', -0.63, 246.37],
        ['05/02/2026', 'RETENCION A CUENTA SAMPLE FUND ALPHA (EUR)', -2.5, 243.87],
        ['SALDO FINAL', '', '', 243.87],
      ],
    ],
    [
      'Trasp. Fondos',
      [
        ['FECHA', 'FONDO DESTINO', 'FONDO ORIGEN', 'IMPORTE'],
        ['06/02/2026', 'SAMPLE FUND BETA', 'SAMPLE FUND ALPHA (EUR)', 120],
      ],
    ],
    [
      'Fondos Inv.',
      [
        ['FONDO', 'NUM. PARTIC.', 'VALORACIÓN'],
        ['SAMPLE FUND ALPHA (EUR)', 2, 200],
        ['TOTAL', '', 200],
      ],
    ],
  ]);
}

function integratedOperationsWorkbook(
  dates = ['02/02/2026', '03/02/2026', '04/02/2026', '05/02/2026'],
): ArrayBuffer {
  return workbookBytes([
    [
      'Operaciones',
      [
        ['EXTRACTOS DE FONDOS INTEGRADOS'],
        ['Periodo 01/02/2026 - 28/02/2026'],
        [],
        ['FECHA', 'CONCEPTO', 'PARTIS', 'VALOR PARTI.', 'IMP. BRUTO', 'COMIS. FONDOS', 'RETENCIÓN', 'EFECT. DIVISA', 'EFECT. EUR'],
        ['MANAGER ALPHA'],
        ['SAMPLE FUND ALPHA', 'EUR', 'IE00B4L5Y983'],
        [],
        ['FECHA', 'CONCEPTO', 'PARTIS', 'VALOR PARTI.', 'IMP. BRUTO', 'COMIS. FONDOS', 'RETENCIÓN', 'EFECT. DIVISA', 'EFECT. EUR'],
        [dates[0], 'SUSCRIPCIÓN NUEVA', 3.333, 30.001, 100, '', '', 100, 100],
        [dates[1], 'REEMBOLSO TOTAL', 2, 50, 100, 0, 1, 100, 100],
        [dates[2], 'T. ENTRADA (I) NUEVA', 2, 50, 100, 0, 0, 100, 100],
        [dates[3], 'T. SALIDA (I) TOTAL', 1, 100, 100, 0, 0, 100, 100],
        [dates[3], 'VALORACIÓN', '', 40, '', '', '', '', 100],
        ['', 'Valoración Total Fondos', '', '', '', '', '', '', 100],
        ['MANAGER BETA'],
        ['US ADVANTAGE "A" ACC', 'USD', 'LU0225737302'],
        [],
        [dates[3], 'SUSCRIPCIÓN', 10, 10.1234, 90, 0, 0, 100, 90],
        [dates[3], 'VALORACIÓN', '', 9.5, '', '', '', '', 95],
      ],
    ],
  ]);
}

describe('Renta 4 workbook parsing', () => {
  it('reads transaction units, day-first dates, EUR cash movements, and transfers', () => {
    const parsed = parseRenta4Workbooks(
      operationsWorkbook(),
      statementWorkbook(),
    );

    expect(parsed.operations).toHaveLength(2);
    expect(parsed.operations[0]).toMatchObject({
      date: '2026-02-02',
      direction: 'BUY',
      kind: 'TRANSFER_IN',
      quantity: 2.5,
      currencyGrossAmount: 250,
      grossAmount: 250,
      netAmount: 250,
      currencyConfirmed: true,
    });
    expect(parsed.operations[1]).toMatchObject({
      kind: 'TRANSFER_OUT',
      currencyConfirmed: true,
    });
    expect(parsed.cashMovements.map(({ category }) => category)).toEqual([
      'deposit',
      'purchase',
      'fee',
      'fee',
      'tax',
    ]);
    expect(parsed.transfers).toHaveLength(1);
    expect(parsed.transfers[0]).toMatchObject({
      date: '2026-02-06',
      amount: 120,
    });
    expect(parsed.issues).toEqual([]);
    expect(parsed.parserDiagnostics).toMatchObject({
      operations: 2,
      transferOut: 1,
      transferIn: 1,
      cashBuys: 0,
      cashSells: 0,
      cashMovements: 5,
      statementTransfers: 1,
      issues: 0,
    });
  });

  it('rejects statements without an explicit euro label', () => {
    const invalidStatement = workbookBytes([
      [
        'Saldo en Divisa',
        [
          ['FECHA', 'CONCEPTO', 'MOVIMIENTOS'],
          ['01/02/2026', 'TRANSF. RECIBIDA', 10],
        ],
      ],
      [
        'Trasp. Fondos',
        [['FECHA', 'FONDO DESTINO', 'FONDO ORIGEN', 'IMPORTE']],
      ],
    ]);

    expect(() =>
      parseRenta4Workbooks(operationsWorkbook(), invalidStatement),
    ).toThrow('explicitly labelled in euros');
  });

  it('reads legacy .xls workbooks as well as .xlsx', () => {
    const operations = workbookBytes([
      ['Operaciones', [
        ['Fecha', 'Tipo operación', 'Participaciones', 'Importe bruto Div.', 'Importe bruto', 'Comisión.', 'Retención', 'Estado'],
        ['SAMPLE FUND DELTA'],
        ['10/06/2024', 'SUSCRIPCIÓN', 2, 80, 80, 0, 0, 'Validada'],
      ]],
    ], 'biff8');
    const parsed = parseRenta4Workbooks(operations, statementWorkbook());
    expect(parsed.operations[0]).toMatchObject({
      date: '2024-06-10',
      kind: 'CASH_BUY',
      quantity: 2,
      grossAmount: 80,
    });
  });

  it('preserves issues from both workbooks and does not import unconfirmed operations', () => {
    const invalidOperations = workbookBytes([
      ['Operaciones', [
        ['Fecha', 'Tipo operación', 'Participaciones', 'Importe bruto Div.', 'Importe bruto', 'Comisión.', 'Retención', 'Estado'],
        ['SAMPLE FUND GAMMA (EUR)'],
        ['12/01/2025', 'SUSCRIPCIÓN', 4, 90, 100, 0, 0, 'Validada'],
        ['13/01/2025', 'SUSCRIPCIÓN', 4, 100, 100, 0, 0, 'Pendiente'],
        ['31/02/2025', 'SUSCRIPCIÓN', 4, 100, 100, 0, 0, 'Validada'],
      ]],
    ]);
    const invalidStatement = workbookBytes([
      ['Saldo en Divisa', [
        ['Datos en Euros'],
        ['FECHA', 'CONCEPTO', 'MOVIMIENTOS'],
        ['14/01/2025', 'UNKNOWN MOVEMENT', -12],
      ]],
      ['Trasp. Fondos', [['FECHA', 'FONDO DESTINO', 'FONDO ORIGEN', 'IMPORTE']]],
    ]);
    const result = parseRenta4Workbooks(invalidOperations, invalidStatement);
    expect(result.operations).toHaveLength(0);
    expect(result.issues.map((issue) => issue.category)).toEqual([
      'Unconfirmed fund currency',
      'Unconfirmed fund operation',
      'Invalid operation date',
      'Unrecognized statement movement',
    ]);
  });

  it('detects and parses the integrated hierarchy without a status column', () => {
    const parsed = parseOperationsWorkbook(integratedOperationsWorkbook());

    expect(parsed.sourceFormat).toBe('INTEGRATED_FUND_STATEMENT');
    expect(parsed.operations).toHaveLength(5);
    expect(parsed.operations.map(({ kind }) => kind)).toEqual([
      'CASH_BUY',
      'CASH_SELL',
      'TRANSFER_IN',
      'TRANSFER_OUT',
      'CASH_BUY',
    ]);
    expect(parsed.operations[0]).toMatchObject({
      fundName: 'SAMPLE FUND ALPHA',
      fundManager: 'MANAGER ALPHA',
      fundIsin: 'IE00B4L5Y983',
      fundCurrency: 'EUR',
      sourceFormat: 'INTEGRATED_FUND_STATEMENT',
      reportUnitPrice: 30.001,
      grossAccountAmount: 100,
      nativeCashAmount: 100,
      eurCashAmount: 100,
      fxRate: 1,
    });
    expect(parsed.operations[0]!.quantity * parsed.operations[0]!.reportUnitPrice!)
      .not.toBe(parsed.operations[0]!.nativeCashAmount);
    expect(parsed.operations[4]).toMatchObject({
      fundName: 'US ADVANTAGE "A" ACC',
      fundManager: 'MANAGER BETA',
      fundIsin: 'LU0225737302',
      fundCurrency: 'USD',
      reportUnitPrice: 10.1234,
      grossAccountAmount: 90,
      nativeCashAmount: 100,
      eurCashAmount: 90,
      fxRate: 0.9,
    });
    expect(parsed.detectedManagers).toEqual(['MANAGER ALPHA', 'MANAGER BETA']);
    expect(parsed.fundIdentities).toHaveLength(2);
    expect(parsed.valuationsIgnored).toBe(2);
    expect(parsed.issues).toEqual([]);
  });

  it('detects the legacy schema independently of the filename', () => {
    const parsed = parseOperationsWorkbook(operationsWorkbook());
    expect(parsed.sourceFormat).toBe('LEGACY_OPERATIONS');
    expect(parsed.operations[0]).toMatchObject({
      sourceFormat: 'LEGACY_OPERATIONS',
      reportUnitPrice: 100,
      nativeCashAmount: 250,
      eurCashAmount: 250,
    });
  });

  it('rejects an operations workbook that matches neither supported schema', () => {
    const unsupported = workbookBytes([
      ['Operaciones', [['DATE', 'TYPE', 'UNITS']]],
    ]);
    expect(() => parseOperationsWorkbook(unsupported)).toThrow(
      'Unsupported operations workbook',
    );
  });

  it('reports missing, invalid, duplicate ISINs and gross/EUR mismatches', () => {
    const invalid = workbookBytes([
      ['Operaciones', [
        ['EXTRACTOS DE FONDOS INTEGRADOS'],
        ['FECHA', 'CONCEPTO', 'PARTIS', 'VALOR PARTI.', 'IMP. BRUTO', 'COMIS. FONDOS', 'RETENCIÓN', 'EFECT. DIVISA', 'EFECT. EUR'],
        ['MANAGER'],
        ['MISSING ISIN', 'EUR', ''],
        ['01/02/2026', 'SUSCRIPCIÓN', 1, 10, 10, 0, 0, 10, 10],
        ['INVALID ISIN', 'EUR', 'IE00B4L5Y984'],
        ['02/02/2026', 'SUSCRIPCIÓN', 1, 10, 10, 0, 0, 10, 10],
        ['CONFLICT A', 'EUR', 'IE00B4L5Y983'],
        ['CONFLICT B', 'EUR', 'IE00B4L5Y983'],
        ['03/02/2026', 'SUSCRIPCIÓN', 1, 10, 11, 0, 0, 10, 10],
        ['04/02/2026', 'SUSCRIPCIÓN', 1, 10, 10, 0, 0, 11, 10],
      ]],
    ]);
    const parsed = parseOperationsWorkbook(invalid);
    expect(parsed.issues.map(({ category }) => category)).toEqual(
      expect.arrayContaining([
        'Missing fund ISIN',
        'Invalid fund ISIN',
        'Duplicate fund ISIN',
        'Inconsistent integrated EUR amount',
        'Inconsistent EUR fund amount',
      ]),
    );
  });

  it('blocks disjoint integrated and statement periods before producing mapping rows', () => {
    const parsed = parseRenta4Workbooks(
      integratedOperationsWorkbook([
        '02/02/2021',
        '03/02/2021',
        '04/02/2021',
        '05/02/2021',
      ]),
      statementWorkbook(),
    );
    expect(parsed.parserDiagnostics.periodCompatibility).toBe('DISJOINT');
    expect(parsed.issues).toContainEqual(
      expect.objectContaining({
        category: 'Report period mismatch',
      }),
    );
  });

  it('warns without blocking a partial operations/statement overlap', () => {
    const parsed = parseRenta4Workbooks(
      integratedOperationsWorkbook(),
      statementWorkbook(),
    );
    expect(parsed.parserDiagnostics.periodCompatibility).toBe(
      'PARTIAL_OVERLAP',
    );
    expect(parsed.issues).toContainEqual(
      expect.objectContaining({
        category: 'Partial report-period overlap',
      }),
    );
  });

  describe('multi-year report sets', () => {
    const header = ['FECHA', 'CONCEPTO', 'PARTIS', 'VALOR PARTI.', 'IMP. BRUTO', 'COMIS. FONDOS', 'RETENCIÓN', 'EFECT. DIVISA', 'EFECT. EUR'];

    function yearOperations(
      period: string,
      fundName: string,
      isin: string,
      row: [string, string, number],
    ): ArrayBuffer {
      return workbookBytes([
        [
          'Operaciones',
          [
            ['EXTRACTOS DE FONDOS INTEGRADOS'],
            [period],
            [],
            header,
            ['MANAGER ALPHA'],
            [fundName, 'EUR', isin],
            [],
            header,
            [row[0], row[1], row[2], 10, 100, 0, 0, 100, 100],
          ],
        ],
      ]);
    }

    function yearStatement(
      transfers: unknown[][],
      cash: unknown[][],
    ): ArrayBuffer {
      return workbookBytes([
        [
          'Saldo en Divisa',
          [['Datos en Euros'], ['FECHA', 'CONCEPTO', 'MOVIMIENTOS', 'SALDO'], ...cash],
        ],
        [
          'Trasp. Fondos',
          [['FECHA', 'FONDO DESTINO', 'FONDO ORIGEN', 'IMPORTE'], ...transfers],
        ],
      ]);
    }

    const out2022 = () =>
      yearOperations('Periodo 01/01/2022 - 31/12/2022', 'FUND ALPHA', 'IE00B4L5Y983', [
        '29/12/2022',
        'T. SALIDA (I) TOTAL',
        10,
      ]);
    const in2023 = () =>
      yearOperations('Periodo 01/01/2023 - 31/12/2023', 'FUND BETA', 'LU0225737302', [
        '03/01/2023',
        'T. ENTRADA (I) NUEVA',
        10,
      ]);
    const stmt2022 = () =>
      yearStatement([], [['20/12/2022', 'TRANSF. RECIBIDA', 100, 100]]);
    const stmt2023 = () =>
      yearStatement(
        [['03/01/2023', 'FUND BETA', 'FUND ALPHA (EUR)', 100]],
        [['10/01/2023', 'TRANSF. RECIBIDA', 5, 105]],
      );

    it('pairs a switch whose legs fall in different years and notes both dates', () => {
      const single = mapToActivities(
        parseRenta4WorkbookSet([out2022()], [stmt2022()]),
      );
      expect(single.diagnostics.mapper.conversionMatches).toBe(0);

      const merged = mapToActivities(
        parseRenta4WorkbookSet([out2022(), in2023()], [stmt2022(), stmt2023()]),
      );
      expect(merged.diagnostics.mapper.conversionMatches).toBe(1);
      expect(merged.diagnostics.parser.mergedFiles).toBe(4);
      const conversion = merged.groups.find(
        (group) => group.category === 'Fund conversion',
      );
      expect(conversion?.activities.map((row) => row.date)).toEqual([
        '2023-01-03',
        '2023-01-03',
      ]);
      expect(conversion?.activities[0]?.comment).toContain('out 2022-12-29');
      expect(conversion?.activities[0]?.comment).toContain('in 2023-01-03');
    });

    it('skips rows repeated by overlapping files', () => {
      const parsed = parseRenta4WorkbookSet(
        [out2022(), out2022()],
        [stmt2022(), stmt2022()],
      );
      expect(parsed.operations).toHaveLength(1);
      expect(parsed.parserDiagnostics.duplicateRowsSkipped).toBeGreaterThan(0);
    });
  });
});
