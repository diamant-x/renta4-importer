import { describe, expect, it } from 'vitest';
import { mapToActivities } from '../src/parser/mapper';
import type {
  CashMovement,
  FundTransfer,
  OperationRow,
  TransferMetadata,
} from '../src/parser/types';
import { denseTransferReport } from './fixtures/dense-report';

function operation(
  key: string,
  fundName: string,
  direction: 'BUY' | 'SELL',
  date: string,
  quantity: number,
  grossAmount: number,
): OperationRow {
  return {
    key,
    date,
    fundName,
    currencyConfirmed: true,
    direction,
    kind: direction === 'BUY' ? 'TRANSFER_IN' : 'TRANSFER_OUT',
    operationLabel: direction === 'BUY' ? 'T. ENTRADA (I)' : 'T. SALIDA (I)',
    quantity,
    currencyGrossAmount: grossAmount,
    grossAmount,
    commission: 0,
    withholding: 0,
    rowNumber: 1,
  };
}

function cash(
  key: string,
  category: CashMovement['category'],
  date: string,
  amount: number,
  fundName?: string,
): CashMovement {
  return { key, date, category, amount, fundName, rowNumber: 1 };
}

function transfer(
  key: string,
  sourceFund: string,
  destinationFund: string,
  date: string,
  amount: number,
): FundTransfer {
  return {
    key,
    date,
    sourceFund,
    destinationFund,
    amount,
    rowNumber: 1,
  };
}

describe('Renta 4 activity mapping', () => {
  it('creates a same-arrival-date conversion and retains both original dates in metadata', () => {
    const result = mapToActivities({
      operations: [
        operation('sell-1', 'SAMPLE FUND ALPHA', 'SELL', '2026-03-01', 4, 1000),
        operation('buy-1', 'SAMPLE FUND BETA', 'BUY', '2026-03-03', 8, 399.7),
      ],
      cashMovements: [],
      transfers: [
        transfer('switch-1', 'SAMPLE FUND ALPHA', 'SAMPLE FUND BETA', '2026-03-03', 399.7),
      ],
      issues: [],
    });

    const conversion = result.groups.find(
      (group) => group.category === 'Fund conversion',
    )!;
    expect(conversion.activities).toHaveLength(2);
    expect(conversion.activities.map((activity) => activity.subtype)).toEqual([
      'CONVERSION_OUT',
      'CONVERSION_IN',
    ]);
    expect(conversion.activities.map((activity) => activity.quantity)).toEqual([
      4,
      8,
    ]);
    expect(conversion.activities.map((activity) => activity.date)).toEqual([
      '2026-03-03',
      '2026-03-03',
    ]);
    expect(conversion.activities.every(
      (activity) =>
        activity.amount === undefined &&
        activity.unitPrice === undefined &&
        activity.fee === 0 &&
        activity.tax === 0,
    )).toBe(true);
    expect(conversion.activities[0]?.sourceGroupId).toBe(
      conversion.activities[1]?.sourceGroupId,
    );
    expect(conversion.activities[0]?.metadata).toMatchObject({
      transfer: {
        sourceOperationDate: '2026-03-01',
        destinationOperationDate: '2026-03-03',
        sourceGrossAmount: 1000,
        destinationGrossAmount: 399.7,
        amountDifference: -600.3,
        matchingWindowDays: 7,
      },
    });
    expect(result.groups).toHaveLength(1);
  });

  it('derives price from reported units and amount and maps cash charges separately', () => {
    const result = mapToActivities({
      operations: [
        {
          ...operation('buy-1', 'SAMPLE FUND ALPHA', 'BUY', '2026-04-02', 2, 250),
          kind: 'CASH_BUY',
          operationLabel: 'SUSCRIPCIÓN',
        },
      ],
      cashMovements: [
        cash('purchase-1', 'purchase', '2026-04-02', -250, 'SAMPLE FUND ALPHA'),
        cash('deposit-1', 'deposit', '2026-04-01', 500),
        cash('fee-1', 'fee', '2026-04-03', -3),
        cash('tax-1', 'tax', '2026-04-03', -1.5, 'SAMPLE FUND ALPHA'),
      ],
      transfers: [],
      issues: [],
    });

    const buy = result.groups.find((group) => group.category === 'BUY')!;
    expect(buy.activities[0]).toMatchObject({
      quantity: 2,
      unitPrice: 125,
      amount: 250,
      currency: 'EUR',
      isDraft: false,
    });
    expect(result.groups.map((group) => group.category)).toEqual(
      expect.arrayContaining(['DEPOSIT', 'FEE', 'TAX']),
    );
  });

  it('accepts a transfer source exactly seven days before arrival but not eight days', () => {
    const atLimit = mapToActivities({
      operations: [
        operation('sell-1', 'SAMPLE FUND ALPHA', 'SELL', '2026-03-01', 2, 200),
        operation('buy-1', 'SAMPLE FUND BETA', 'BUY', '2026-03-08', 4, 200),
      ],
      cashMovements: [],
      transfers: [
        transfer('switch-1', 'SAMPLE FUND ALPHA', 'SAMPLE FUND BETA', '2026-03-08', 200),
      ],
      issues: [],
    });
    const outsideLimit = mapToActivities({
      operations: [
        operation('sell-1', 'SAMPLE FUND ALPHA', 'SELL', '2026-03-01', 2, 200),
        operation('buy-1', 'SAMPLE FUND BETA', 'BUY', '2026-03-09', 4, 200),
      ],
      cashMovements: [],
      transfers: [
        transfer('switch-2', 'SAMPLE FUND ALPHA', 'SAMPLE FUND BETA', '2026-03-09', 200),
      ],
      issues: [],
    });

    expect(atLimit.groups.some((group) => group.category === 'Fund conversion')).toBe(true);
    expect(outsideLimit.groups.some((group) => group.category === 'Fund conversion')).toBe(false);
  });

  it('keeps duplicate same-day candidates as separate drafts and blocks unmatched cash trades', () => {
    const buyA = {
      ...operation('operation-abc-1', 'SAMPLE FUND ALPHA', 'BUY', '2026-05-02', 2, 200),
      kind: 'CASH_BUY' as const,
      operationLabel: 'SUSCRIPCIÓN',
    };
    const buyB = {
      ...operation('operation-abc-2', 'SAMPLE FUND ALPHA', 'BUY', '2026-05-02', 2, 200),
      kind: 'CASH_BUY' as const,
      operationLabel: 'SUSCRIPCIÓN',
    };
    const result = mapToActivities({
      operations: [buyA, buyB],
      cashMovements: [
        cash('purchase-a', 'purchase', '2026-05-02', -200, 'SAMPLE FUND ALPHA'),
      ],
      transfers: [],
      issues: [],
    });

    expect(result.groups.filter((group) => group.isDraft)).toHaveLength(2);
    expect(result.groups.filter((group) => group.category === 'Unmatched fund cash movement'))
      .toHaveLength(1);
    expect(result.groups.filter((group) => group.category === 'Unmatched BUY'))
      .toHaveLength(2);
    expect(result.groups.every((group) => !group.importable)).toBe(true);
  });

  it('globally assigns identical outgoing operations to distinct transfers', () => {
    const result = mapToActivities({
      operations: [
        operation('sell-a', 'SAMPLE FUND ALPHA', 'SELL', '2026-06-02', 2, 200),
        operation('sell-b', 'SAMPLE FUND ALPHA', 'SELL', '2026-06-02', 2, 200),
        operation('buy-a', 'SAMPLE FUND BETA', 'BUY', '2026-06-02', 4, 200),
        operation('buy-b', 'SAMPLE FUND GAMMA', 'BUY', '2026-06-02', 5, 200),
      ],
      cashMovements: [],
      transfers: [
        transfer('switch-1', 'SAMPLE FUND ALPHA', 'SAMPLE FUND BETA', '2026-06-02', 200),
        transfer('switch-2', 'SAMPLE FUND ALPHA', 'SAMPLE FUND GAMMA', '2026-06-02', 200),
      ],
      issues: [],
    });

    const conversions = result.groups.filter(
      (group) => group.category === 'Fund conversion',
    );
    expect(conversions).toHaveLength(2);
    expect(conversions.flatMap((group) => group.activities)).toHaveLength(4);
    expect(new Set(
      conversions.map(
        (group) => group.activities.find(
          (activity) => activity.subtype === 'CONVERSION_OUT',
        )?.sourceRecordId,
      ),
    ).size).toBe(2);
    expect(conversions.every((group) =>
      group.activities.every((activity) => activity.metadata?.transfer),
    )).toBe(true);
  });

  it('globally matches exact duplicate October cash purchases', () => {
    const purchases = [
      ['dws-a', 'DWS INVEST II GLOBAL (EUR)', '2026-10-06'],
      ['dws-b', 'DWS INVEST II GLOBAL (EUR)', '2026-10-08'],
      ['nordea-a', 'NORDEA 2 BETAPLUS (EUR)', '2026-10-05'],
      ['nordea-b', 'NORDEA 2 BETAPLUS (EUR)', '2026-10-07'],
    ].map(([key, fundName, date], index) => ({
      ...operation(key!, fundName!, 'BUY', date!, 1, 1000),
      kind: 'CASH_BUY' as const,
      operationLabel: 'SUSCRIPCIÓN',
      rowNumber: index + 1,
    }));
    const movements = purchases.map((purchase, index) =>
      cash(
        `purchase-${index}`,
        'purchase',
        purchase.date,
        -1000,
        purchase.fundName,
      ),
    );

    const result = mapToActivities({
      operations: purchases,
      cashMovements: movements,
      transfers: [],
      issues: [],
    });

    expect(result.groups.filter((group) => group.category === 'BUY')).toHaveLength(4);
    expect(result.groups.filter((group) =>
      group.category === 'Unmatched BUY' ||
      group.category === 'Unmatched fund cash movement',
    )).toHaveLength(0);
    expect(result.diagnostics.mapper.matchedCashTrades).toBe(4);
    expect(result.diagnostics.mapper.unmatchedCashTrades).toBe(0);
  });

  it('minimizes aggregate cash date distance without sacrificing full matching', () => {
    const operations = [
      {
        ...operation('buy-03', 'SAMPLE FUND ALPHA', 'BUY', '2026-10-03', 1, 1000),
        kind: 'CASH_BUY' as const,
        operationLabel: 'SUSCRIPCIÓN',
        rowNumber: 1,
      },
      {
        ...operation('buy-04', 'SAMPLE FUND ALPHA', 'BUY', '2026-10-04', 1, 1000),
        kind: 'CASH_BUY' as const,
        operationLabel: 'SUSCRIPCIÓN',
        rowNumber: 2,
      },
    ];
    const result = mapToActivities({
      operations,
      cashMovements: [
        { ...cash('cash-04', 'purchase', '2026-10-04', -1000, 'SAMPLE FUND ALPHA'), rowNumber: 1 },
        { ...cash('cash-01', 'purchase', '2026-10-01', -1000, 'SAMPLE FUND ALPHA'), rowNumber: 2 },
      ],
      transfers: [],
      issues: [],
    });

    const buyRows = result.groups.filter((group) => group.category === 'BUY');
    expect(buyRows).toHaveLength(2);
    expect(
      buyRows.find((group) => group.id === 'buy-03')?.activities[0]?.metadata,
    ).toMatchObject({ cashMatch: { movementDate: '2026-10-01' } });
    expect(
      buyRows.find((group) => group.id === 'buy-04')?.activities[0]?.metadata,
    ).toMatchObject({ cashMatch: { movementDate: '2026-10-04' } });
    expect(result.diagnostics.mapper.matchedCashTrades).toBe(2);
  });

  it('matches all 265 dense transfer legs once despite repeated values and NAV differences', () => {
    const result = mapToActivities(denseTransferReport());
    const conversions = result.groups.filter(
      (group) => group.category === 'Fund conversion',
    );
    const legs = conversions.flatMap((group) => group.activities);

    expect(conversions).toHaveLength(265);
    expect(legs).toHaveLength(530);
    expect(new Set(legs.map((activity) => activity.sourceRecordId)).size).toBe(530);
    expect(conversions.every((group) =>
      group.activities.every((activity) => activity.date === group.date),
    )).toBe(true);
    expect(legs.every((activity) => {
      const metadata = activity.metadata as { transfer?: TransferMetadata } | undefined;
      return (
        metadata?.transfer?.sourceOperationDate &&
        metadata.transfer.destinationOperationDate
      );
    })).toBe(true);
    expect(conversions.some((group) =>
      group.activities.some((activity) => {
        const metadata = activity.metadata as
          | { transfer?: TransferMetadata }
          | undefined;
        return (
          metadata?.transfer?.amountDifference !== undefined &&
          Math.abs(metadata.transfer.amountDifference) === 0.3
        );
      }),
    )).toBe(true);
    expect(result.diagnostics.mapper.unmatchedTransferOperations).toBe(0);
    expect(result.groups.some((group) =>
      group.category === 'BUY' ||
      group.category === 'SELL' ||
      group.category === 'Unmatched BUY' ||
      group.category === 'Unmatched SELL',
    )).toBe(false);
  });

  it('maps a synthetic 568-operation report without reusing repeated transfer rows', () => {
    const transferCount = 265;
    const cashTradeCount = 38;
    const feeCount = 22;
    const sourceOperations = Array.from({ length: transferCount }, (_, index) =>
      operation(`source-${index}`, 'SAMPLE SOURCE FUND', 'SELL', '2026-07-01', 1, 200),
    );
    const destinationOperations = Array.from({ length: transferCount }, (_, index) =>
      operation(
        `destination-${index}`,
        `SAMPLE DESTINATION FUND ${index}`,
        'BUY',
        '2026-07-02',
        2,
        200,
      ),
    );
    const transfers = Array.from({ length: transferCount }, (_, index) =>
      transfer(
        `switch-${index}`,
        'SAMPLE SOURCE FUND',
        `SAMPLE DESTINATION FUND ${index}`,
        '2026-07-02',
        200,
      ),
    );
    const cashOperations = Array.from({ length: cashTradeCount }, (_, index) => ({
      ...operation(
        `cash-buy-${index}`,
        `SAMPLE CASH FUND ${index}`,
        'BUY',
        '2026-07-03',
        1,
        index + 1,
      ),
      kind: 'CASH_BUY' as const,
      operationLabel: 'SUSCRIPCIÓN',
    }));
    const cashMovements = [
      ...Array.from({ length: cashTradeCount }, (_, index) =>
        cash(
          `purchase-${index}`,
          'purchase',
          '2026-07-03',
          -(index + 1),
          `SAMPLE CASH FUND ${index}`,
        ),
      ),
      ...Array.from({ length: feeCount }, (_, index) =>
        cash(`fee-${index}`, 'fee', '2026-07-04', -(index + 1)),
      ),
    ];

    const result = mapToActivities({
      operations: [
        ...sourceOperations,
        ...destinationOperations,
        ...cashOperations,
      ],
      cashMovements,
      transfers,
      issues: [],
    });
    const conversions = result.groups.filter(
      (group) => group.category === 'Fund conversion',
    );
    const importedConversionLegs = conversions.flatMap((group) => group.activities);

    expect(conversions).toHaveLength(transferCount);
    expect(importedConversionLegs).toHaveLength(transferCount * 2);
    expect(new Set(importedConversionLegs.map((activity) =>
      activity.sourceRecordId,
    )).size).toBe(transferCount * 2);
    expect(result.groups.filter((group) => group.category === 'BUY')).toHaveLength(
      cashTradeCount,
    );
    expect(result.groups.filter((group) => group.category === 'FEE')).toHaveLength(
      feeCount,
    );
  }, 15_000);

  it('requires a unique exact destination anchor and leaves a missing leg review-only', () => {
    const result = mapToActivities({
      operations: [
        operation('sell-a', 'SAMPLE FUND ALPHA', 'SELL', '2026-06-02', 2, 200),
        operation('buy-a', 'SAMPLE FUND BETA', 'BUY', '2026-06-02', 4, 199.99),
      ],
      cashMovements: [],
      transfers: [
        transfer('switch-1', 'SAMPLE FUND ALPHA', 'SAMPLE FUND BETA', '2026-06-02', 200),
      ],
      issues: [],
    });

    const unresolved = result.groups.find((group) => group.id === 'switch-1')!;
    expect(unresolved.importable).toBe(false);
    expect(unresolved.activities).toHaveLength(0);
    expect(unresolved.reviewReason).toContain('destination fund');
    expect(result.groups.some((group) => group.category === 'Fund conversion')).toBe(false);
  });

  it('rejects an ambiguous destination even when source matching is otherwise complete', () => {
    const result = mapToActivities({
      operations: [
        operation('sell-a', 'SAMPLE FUND ALPHA', 'SELL', '2026-06-02', 2, 200),
        operation('buy-a', 'SAMPLE FUND BETA', 'BUY', '2026-06-02', 4, 200),
        operation('buy-b', 'SAMPLE FUND BETA', 'BUY', '2026-06-02', 4, 200),
      ],
      cashMovements: [],
      transfers: [
        transfer('switch-1', 'SAMPLE FUND ALPHA', 'SAMPLE FUND BETA', '2026-06-02', 200),
      ],
      issues: [],
    });

    expect(result.groups.find((group) => group.id === 'switch-1')?.reviewReason)
      .toContain('multiple exact incoming');
    expect(result.groups.some((group) => group.category === 'Fund conversion')).toBe(false);
  });

  it('does not double-count trade commission or treat a transfer entry as a cash subscription', () => {
    const result = mapToActivities({
      operations: [{
        ...operation('buy-a', 'SAMPLE FUND ALPHA', 'BUY', '2025-01-03', 5, 250),
        kind: 'CASH_BUY',
        operationLabel: 'SUSCRIPCIÓN',
        commission: 2,
      }],
      cashMovements: [
        cash('purchase-a', 'purchase', '2025-01-03', -250, 'SAMPLE FUND ALPHA'),
      ],
      transfers: [],
      issues: [],
    });
    const trade = result.groups.find((group) => group.id === 'buy-a')!;
    expect(trade.isDraft).toBe(false);
    expect(trade.activities[0]?.fee).toBe(2);
    expect(result.groups.filter((group) => group.category === 'FEE')).toHaveLength(0);
  });

  it('leaves repeated identical source records visible but non-importable', () => {
    const result = mapToActivities({
      operations: [
        {
          ...operation('operation-abc-1', 'SAMPLE FUND ALPHA', 'BUY', '2025-02-02', 3, 300),
          kind: 'CASH_BUY',
          operationLabel: 'SUSCRIPCIÓN',
        },
        {
          ...operation('operation-abc-2', 'SAMPLE FUND ALPHA', 'BUY', '2025-02-02', 3, 300),
          kind: 'CASH_BUY',
          operationLabel: 'SUSCRIPCIÓN',
        },
      ],
      cashMovements: [
        cash('cash-def-1', 'deposit', '2025-02-01', 100),
        cash('cash-def-2', 'deposit', '2025-02-01', 100),
      ],
      transfers: [],
      issues: [],
    });
    expect(result.groups).toHaveLength(4);
    expect(result.groups.every((group) => !group.importable)).toBe(true);
  });

  it('does not turn an unmatched transfer operation into a cash BUY or SELL', () => {
    const result = mapToActivities({
      operations: [
        operation('sell-a', 'SAMPLE FUND ALPHA', 'SELL', '2025-03-03', 2, 200),
      ],
      cashMovements: [],
      transfers: [],
      issues: [],
    });
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({
      category: 'Unmatched fund transfer operation',
      importable: false,
      activities: [],
    });
  });

  it('uses gross sale proceeds and emits withholding only as a standalone tax', () => {
    const result = mapToActivities({
      operations: [{
        ...operation('sell-a', 'SAMPLE FUND ALPHA', 'SELL', '2025-04-02', 2, 200),
        kind: 'CASH_SELL',
        operationLabel: 'REEMBOLSO',
        withholding: 40,
      }],
      cashMovements: [
        cash('sale-a', 'sale', '2025-04-02', 200, 'SAMPLE FUND ALPHA (EUR)'),
        cash('tax-a', 'tax', '2025-04-03', -40, 'SAMPLE FUND ALPHA (EUR)'),
      ],
      transfers: [],
      issues: [],
    });

    const sell = result.groups.find((group) => group.category === 'SELL')!;
    expect(sell.activities[0]).toMatchObject({
      amount: 200,
      fee: undefined,
    });
    expect(sell.activities[0]?.tax).toBeUndefined();
    expect(result.groups.filter((group) => group.category === 'TAX')).toHaveLength(1);
    expect(result.groups.filter(
      (group) => group.reviewReason?.includes('No uniquely matched cash withholding'),
    )).toHaveLength(0);
  });

  it('does not suppress missing withholding review for ambiguous or repeated tax rows', () => {
    const operationA = {
      ...operation('sell-a', 'SAMPLE FUND ALPHA', 'SELL', '2026-08-02', 2, 200),
      kind: 'CASH_SELL' as const,
      operationLabel: 'REEMBOLSO',
      withholding: 40,
    };
    const operationB = {
      ...operation('sell-b', 'SAMPLE FUND ALPHA', 'SELL', '2026-08-02', 2, 200),
      kind: 'CASH_SELL' as const,
      operationLabel: 'REEMBOLSO',
      withholding: 40,
    };
    const repeatedTax = cash('tax-abc-1', 'tax', '2026-08-03', -40, 'SAMPLE FUND ALPHA');
    const result = mapToActivities({
      operations: [operationA, operationB],
      cashMovements: [
        repeatedTax,
        { ...repeatedTax, key: 'tax-abc-2' },
      ],
      transfers: [],
      issues: [],
    });

    expect(result.groups.filter(
      (group) => group.category === 'TAX' &&
        group.reviewReason?.includes('No uniquely matched cash withholding'),
    ).length).toBeGreaterThanOrEqual(1);
  });
});
