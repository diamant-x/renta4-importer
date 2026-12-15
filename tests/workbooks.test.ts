import * as XLSX from '@e965/xlsx';
import { describe, expect, it } from 'vitest';
import { parseRenta4Workbooks } from '../src/parser/workbooks';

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
        ['Fecha', 'Tipo operación', 'Participaciones', 'Importe bruto Div.', 'Importe bruto', 'Comisión.', 'Retención', 'Estado'],
        ['SAMPLE FUND ALPHA (EUR)', '', '', '', '', ''],
        ['02/02/2026', 'T. ENTRADA (I)', 2.5, 250, 250, 0, 0, 'Validada'],
        ['03/02/2026', 'T. SALIDA (I)', 1.25, 137.5, 137.5, 0, 2.5, 'Validada'],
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
      quantity: 2.5,
      grossAmount: 250,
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

  it('does not hide a nonzero movement on a malformed summary row', () => {
    const invalidStatement = workbookBytes([
      [
        'Saldo en Divisa',
        [
          ['Datos en Euros'],
          ['FECHA', 'CONCEPTO', 'MOVIMIENTOS'],
          ['SALDO FINAL', '', 10],
        ],
      ],
      [
        'Trasp. Fondos',
        [['FECHA', 'FONDO DESTINO', 'FONDO ORIGEN', 'IMPORTE']],
      ],
    ]);

    const parsed = parseRenta4Workbooks(operationsWorkbook(), invalidStatement);
    expect(parsed.issues.map((issue) => issue.category)).toContain(
      'Incomplete cash movement',
    );
  });

  it('does not hide a malformed non-empty movement on a summary row', () => {
    const invalidStatement = workbookBytes([
      [
        'Saldo en Divisa',
        [
          ['Datos en Euros'],
          ['FECHA', 'CONCEPTO', 'MOVIMIENTOS'],
          ['SALDO FINAL', '', 'not-a-number'],
        ],
      ],
      [
        'Trasp. Fondos',
        [['FECHA', 'FONDO DESTINO', 'FONDO ORIGEN', 'IMPORTE']],
      ],
    ]);

    const parsed = parseRenta4Workbooks(operationsWorkbook(), invalidStatement);
    expect(parsed.issues.map((issue) => issue.category)).toContain(
      'Incomplete cash movement',
    );
  });

  it('reads legacy .xls workbooks as well as .xlsx', () => {
    const operations = workbookBytes([
      ['Operaciones', [
        ['Fecha', 'Tipo operación', 'Participaciones', 'Importe bruto Div.', 'Importe bruto', 'Comisión.', 'Retención', 'Estado'],
        ['SAMPLE FUND DELTA (EUR)'],
        ['10/06/2024', 'SUSCRIPCIÓN', 2, 80, 80, 0, 0, 'Validada'],
      ]],
    ], 'biff8');
    const parsed = parseRenta4Workbooks(operations, statementWorkbook());
    expect(parsed.operations[0]).toMatchObject({
      date: '2024-06-10',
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
});
