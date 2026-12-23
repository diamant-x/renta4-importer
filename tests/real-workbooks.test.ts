import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mapToActivities } from '../src/parser/mapper';
import {
  parseOperationsWorkbook,
  parseRenta4Workbooks,
} from '../src/parser/workbooks';
import { isValidIsin } from '../src/fund-identity';

const operationsPath = process.env.R4_OPERATIONS_WORKBOOK;
const statementPath = process.env.R4_STATEMENT_WORKBOOK;
const integratedOperationsPath =
  process.env.R4_INTEGRATED_OPERATIONS_WORKBOOK;
const integrated2021OperationsPath =
  process.env.R4_2021_INTEGRATED_OPERATIONS_WORKBOOK;
const statement2021Path =
  process.env.R4_2021_STATEMENT_WORKBOOK;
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

  (integratedOperationsPath ? it : it.skip)(
    'parses the supplied integrated workbook without a matching statement',
    () => {
      const parsed = parseOperationsWorkbook(
        arrayBuffer(integratedOperationsPath!),
      );

      expect(parsed.sourceFormat).toBe('INTEGRATED_FUND_STATEMENT');
      expect(parsed.operations).toHaveLength(161);
      expect(
        parsed.operations.filter(({ kind }) => kind === 'CASH_BUY'),
      ).toHaveLength(108);
      expect(
        parsed.operations.filter(({ kind }) => kind === 'CASH_SELL'),
      ).toHaveLength(2);
      expect(
        parsed.operations.filter(({ kind }) => kind === 'TRANSFER_IN'),
      ).toHaveLength(24);
      expect(
        parsed.operations.filter(({ kind }) => kind === 'TRANSFER_OUT'),
      ).toHaveLength(27);
      expect(parsed.fundIdentities).toHaveLength(16);
      expect(
        parsed.fundIdentities.filter(
          (identity) =>
            identity.fundIsin && isValidIsin(identity.fundIsin),
        ),
      ).toHaveLength(16);
      expect(
        parsed.fundIdentities.filter(
          (identity) => identity.fundCurrency === 'EUR',
        ),
      ).toHaveLength(15);
      expect(
        parsed.fundIdentities.filter(
          (identity) => identity.fundCurrency === 'USD',
        ),
      ).toHaveLength(1);
      expect(parsed.valuationsIgnored).toBe(16);
      expect(parsed.issues).toEqual([]);
    },
  );

  (
    integrated2021OperationsPath && statement2021Path
      ? it
      : it.skip
  )(
    'reconciles the supplied 2021 integrated purchases and preserves incomplete boundary legs',
    () => {
      const parsed = parseRenta4Workbooks(
        arrayBuffer(integrated2021OperationsPath!),
        arrayBuffer(statement2021Path!),
      );
      const mapped = mapToActivities(parsed);
      const buys = mapped.groups.filter((group) => group.category === 'BUY');
      const purchases = mapped.groups.filter(
        (group) => group.category === 'Unmatched fund cash movement' &&
          group.reviewReason?.toLowerCase().includes('operations row'),
      );
      const boundary = mapped.groups.filter(
        (group) =>
          group.category === 'Unmatched fund transfer operation' &&
          group.reviewReason?.includes('report boundary'),
      );

      expect(parsed.parserDiagnostics).toMatchObject({
        operations: 161,
        transferOut: 27,
        transferIn: 24,
        cashBuys: 108,
        cashSells: 2,
        fundIdentityCount: 16,
        valuationsIgnored: 16,
        issues: 0,
      });
      expect(mapped.diagnostics.mapper).toMatchObject({
        conversionMatches: 24,
        matchedCashTrades: 108,
        unmatchedCashTrades: 0,
        unmatchedCashMovements: 0,
        boundaryTransferReviews: 3,
      });
      expect(buys).toHaveLength(108);
      expect(buys.every(
        (group) =>
          group.activities.length === 1 &&
          !group.activities[0]!.isDraft &&
          group.importable,
      )).toBe(true);
      expect(purchases).toHaveLength(0);
      expect(boundary).toHaveLength(3);
      expect(boundary.every((group) => !group.importable)).toBe(true);
      expect(boundary.map((group) => group.amount).sort()).toEqual([
        200,
        750,
        1000,
      ]);
    },
  );
});
