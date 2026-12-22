import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mapToActivities } from '../src/parser/mapper';
import { parseRenta4Workbooks } from '../src/parser/workbooks';

const operationsPath = process.env.R4_OPERATIONS_WORKBOOK;
const statementPath = process.env.R4_STATEMENT_WORKBOOK;
const realWorkbookTest =
  operationsPath && statementPath ? it : it.skip;

function arrayBuffer(path: string): ArrayBuffer {
  const bytes = readFileSync(path);
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
}

describe('production Renta 4 workbooks', () => {
  realWorkbookTest('matches the full expected parser and mapper report', () => {
    const parsed = parseRenta4Workbooks(
      arrayBuffer(operationsPath!),
      arrayBuffer(statementPath!),
    );
    const mapped = mapToActivities(parsed);

    expect(parsed.parserDiagnostics).toMatchObject({
      operations: 568,
      transferOut: 265,
      transferIn: 265,
      cashBuys: 36,
      cashSells: 2,
      cashMovements: 60,
      statementTransfers: 265,
      issues: 0,
    });
    expect(mapped.diagnostics.mapper).toMatchObject({
      conversionMatches: 265,
      conversionActivities: 530,
      unmatchedTransferOperations: 0,
      matchedCashTrades: 38,
      unmatchedCashTrades: 0,
      unmatchedCashMovements: 0,
    });
    expect(mapped.groups.filter((group) => group.category === 'Fund conversion'))
      .toHaveLength(265);
    expect(mapped.groups.filter((group) => group.category === 'BUY')).toHaveLength(36);
    expect(mapped.groups.filter((group) => group.category === 'SELL')).toHaveLength(2);
    expect(mapped.groups.filter((group) => group.category === 'DEPOSIT')).toHaveLength(10);
    expect(mapped.groups.filter((group) => group.category === 'WITHDRAWAL')).toHaveLength(2);
    expect(mapped.groups.filter((group) => group.category === 'FEE')).toHaveLength(8);
    expect(mapped.groups.filter((group) => group.category === 'TAX')).toHaveLength(2);
  });
});
