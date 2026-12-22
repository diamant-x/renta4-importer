import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'vite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as XLSX from '@e965/xlsx';
import { denseTransferReport } from './fixtures/dense-report';

let outputDirectory = '';
let bundledMapToActivities: typeof import('../src/parser/mapper').mapToActivities;
let bundledParseRenta4Workbooks: typeof import('../src/parser/workbooks').parseRenta4Workbooks;

function workbookBytes(
  sheets: Array<[string, unknown[][]]>,
): ArrayBuffer {
  const workbook = XLSX.utils.book_new();
  for (const [name, rows] of sheets) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), name);
  }
  return XLSX.write(workbook, {
    type: 'array',
    bookType: 'biff8',
  }) as ArrayBuffer;
}

describe('browser-targeted mapper bundle', () => {
  beforeAll(async () => {
    outputDirectory = mkdtempSync(join(tmpdir(), 'renta4-browser-bundle-'));
    await build({
      configFile: false,
      build: {
        target: ['chrome107', 'edge107', 'firefox104', 'safari16'],
        lib: {
          entry: resolve('src/browser-test-entry.ts'),
          formats: ['es'],
          fileName: () => 'browser-test.js',
        },
        outDir: outputDirectory,
        emptyOutDir: true,
        minify: true,
        sourcemap: false,
      },
      logLevel: 'silent',
    });
    const bundled = await import(
      `${pathToFileURL(join(outputDirectory, 'browser-test.js')).href}?${Date.now()}`
    );
    bundledMapToActivities = bundled.mapToActivities;
    bundledParseRenta4Workbooks = bundled.parseRenta4Workbooks;
  }, 30_000);

  afterAll(() => {
    rmSync(outputDirectory, { recursive: true, force: true });
  });

  it('completes all 265 conversions through minified generated code', () => {
    const result = bundledMapToActivities(denseTransferReport());

    expect(result.groups.filter((group) => group.category === 'Fund conversion'))
      .toHaveLength(265);
    expect(result.diagnostics.mapper).toMatchObject({
      conversionMatches: 265,
      conversionActivities: 530,
      unmatchedTransferOperations: 0,
    });
  });

  it('reads XLSX ArrayBuffer rows through the bundled parser', () => {
    const operations = workbookBytes([
      ['Operaciones', [
        ['Fecha', 'Tipo operación', 'Participaciones', 'Importe bruto Div.', 'Importe bruto', 'Importe neto', 'Comisión.', 'Retención', 'Estado'],
        ['SOURCE FUND (EUR)'],
        ['01/10/2026', 'T. SALIDA (I)', 1, 1000, 1000, 1000, 0, 0, 'Validada'],
        ['DESTINATION FUND (EUR)'],
        ['03/10/2026', 'T. ENTRADA (I)', 2, 999.7, 999.7, 999.7, 0, 0, 'Validada'],
      ]],
    ]);
    const statement = workbookBytes([
      ['Saldo en Divisa', [
        ['Datos en Euros'],
        ['FECHA', 'CONCEPTO', 'MOVIMIENTOS'],
      ]],
      ['Trasp. Fondos', [
        ['FECHA', 'FONDO DESTINO', 'FONDO ORIGEN', 'IMPORTE'],
        ['03/10/2026', 'DESTINATION FUND (EUR)', 'SOURCE FUND (EUR)', 999.7],
      ]],
    ]);

    const parsed = bundledParseRenta4Workbooks(operations, statement);
    const mapped = bundledMapToActivities(parsed);
    expect(parsed.parserDiagnostics).toMatchObject({
      operations: 2,
      transferOut: 1,
      transferIn: 1,
      statementTransfers: 1,
      issues: 0,
    });
    expect(mapped.diagnostics.mapper).toMatchObject({
      conversionMatches: 1,
      conversionActivities: 2,
      unmatchedTransferOperations: 0,
    });
  });
});
