import { describe, expect, it } from 'vitest';
import { recordFundsInEur } from '../src/parser/eur-restatement';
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

function integratedOperation(
  key: string,
  fundName: string,
  isin: string,
  currency: 'EUR' | 'USD',
  kind: OperationRow['kind'],
  date: string,
  quantity: number,
  unitPrice: number,
  nativeAmount: number,
  eurAmount: number,
): OperationRow {
  return {
    ...operation(
      key,
      fundName,
      kind.endsWith('OUT') || kind === 'CASH_SELL' ? 'SELL' : 'BUY',
      date,
      quantity,
      eurAmount,
    ),
    sourceFormat: 'INTEGRATED_FUND_STATEMENT',
    fundManager: 'SAMPLE MANAGER',
    fundIsin: isin,
    fundCurrency: currency,
    fundIdentityKey: `INTEGRATED_FUND_STATEMENT|${isin}|${currency}`,
    kind,
    operationLabel:
      kind === 'CASH_BUY'
        ? 'SUSCRIPCIÓN NUEVA'
        : kind === 'CASH_SELL'
          ? 'REEMBOLSO TOTAL'
          : kind === 'TRANSFER_IN'
            ? 'T. ENTRADA (I) NUEVA'
            : 'T. SALIDA (I) TOTAL',
    reportUnitPrice: unitPrice,
    nativeCashAmount: nativeAmount,
    eurCashAmount: eurAmount,
    grossAccountAmount: eurAmount,
    fxRate: eurAmount / nativeAmount,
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
  it.each([
    [
      'SEILERN WORLD GROWTH "UR" (EUR)',
      'SEILERN WORLD GROWTH UR (EUR)',
    ],
    [
      'POLAR CAP GLB TECHNO "R" (EUR) D',
      'POLAR CAP GLB TECHNO R (EUR) D',
    ],
    [
      'COMGEST GROWTH EUROPE OPPORT "EUR"',
      'COMGEST GROWTH EUROPE OPPORT EUR',
    ],
    [
      'POLAR CAP GLB INSURANCE "E" (EUR)',
      'POLAR CAP GLB INSURANCE E (EUR)',
    ],
  ])('matches the quoted 2021 alias %s without a paired review row', (
    operationName,
    movementName,
  ) => {
    const buy = integratedOperation(
      `buy-${operationName}`,
      operationName,
      'IE00B4L5Y983',
      'EUR',
      'CASH_BUY',
      '2021-08-18',
      2,
      100,
      200,
      200,
    );
    const result = mapToActivities({
      operations: [buy],
      cashMovements: [
        cash('purchase', 'purchase', '2021-08-18', -200, movementName),
      ],
      transfers: [],
      issues: [],
    });

    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({
      category: 'BUY',
      isDraft: false,
      importable: true,
    });
    expect(result.groups[0]?.activities[0]?.metadata).toMatchObject({
      cashMatch: {
        matchingMethod: 'exact-alias',
        confidence: 'high',
        eurAmount: 200,
      },
    });
    expect(result.diagnostics.mapper).toMatchObject({
      matchedCashTrades: 1,
      exactAliasCashMatches: 1,
      fuzzyAliasCashMatches: 0,
      unmatchedCashMovements: 0,
    });
    expect(result.diagnostics.mapper.cashMatchDiagnostics?.[0]).toMatchObject({
      operationName,
      operationAmount: 200,
      operationCurrency: 'EUR',
      currencyConfirmed: true,
      matchedMovementKey: 'purchase',
      matchingMethod: 'exact-alias',
      candidates: [
        expect.objectContaining({
          movementName: movementName,
          signMatches: true,
          amountMatches: true,
          dateMatches: true,
          nameExact: true,
          constrained: true,
        }),
      ],
    });
  });

  it.each([
    [
      'DPAM B EQUITIES NEWG "B" (EUR)',
      'DPAM INV B EQ NEWGEMS SUSTAINABLE B',
    ],
    [
      'BNP PARIBAS ENERGY TRANSITION "C"(EUR)A',
      'BNP ENERGY TRANSITION C (EUR) ACC',
    ],
    [
      'CT (LUX) I GLOBAL SM "AE" (EUR)',
      'THREADNEEDLE (LUX) GL SMALL CO AE (EUR',
    ],
    [
      'AB SICAV I - SUSTAINA "A" (EUR) A',
      'AB FCP I - SUSTAINABL A (EUR)',
    ],
    [
      'GROUPAMA AVENIR EURO "N" (EUR) ACC',
      'GROUPAMA AVENIR EURO N (EUR)',
    ],
  ])('matches the constrained broker abbreviation %s', (
    operationName,
    movementName,
  ) => {
    const buy = integratedOperation(
      `buy-${operationName}`,
      operationName,
      'IE00B4L5Y983',
      'EUR',
      'CASH_BUY',
      '2021-09-01',
      2,
      100,
      200,
      200,
    );
    const result = mapToActivities({
      operations: [buy],
      cashMovements: [
        cash('purchase', 'purchase', '2021-09-02', -200, movementName),
      ],
      transfers: [],
      issues: [],
    });

    expect(result.groups.filter((group) => group.category === 'BUY')).toHaveLength(1);
    expect(result.groups[0]?.activities[0]?.metadata).toMatchObject({
      cashMatch: {
        matchingMethod: 'unique-constrained-fuzzy',
        dateDistanceDays: 1,
        eurAmount: 200,
      },
    });
    expect(result.diagnostics.mapper).toMatchObject({
      matchedCashTrades: 1,
      exactAliasCashMatches: 0,
      fuzzyAliasCashMatches: 1,
      ambiguousCashMatches: 0,
    });
  });

  it('leaves tied fuzzy candidates unmatched without reusing either cash row', () => {
    const buy = integratedOperation(
      'buy',
      'DWS GLOBAL NEWG "A" (EUR)',
      'IE00B4L5Y983',
      'EUR',
      'CASH_BUY',
      '2021-09-01',
      2,
      100,
      200,
      200,
    );
    const result = mapToActivities({
      operations: [buy],
      cashMovements: [
        cash('purchase-1', 'purchase', '2021-09-01', -200, 'DWS INV GLB NEWGEMS A'),
        cash('purchase-2', 'purchase', '2021-09-01', -200, 'DWS INV GLB NEWGEMS A'),
      ],
      transfers: [],
      issues: [],
    });

    expect(result.groups.filter((group) => group.category === 'Unmatched BUY'))
      .toHaveLength(1);
    expect(result.groups.filter((group) =>
      group.category === 'Unmatched fund cash movement',
    )).toHaveLength(2);
    expect(result.groups.every((group) =>
      !group.importable || group.isDraft,
    )).toBe(true);
    expect(result.groups[0]?.reviewReason).toContain('too close');
    expect(result.diagnostics.mapper.matchedCashTrades).toBe(0);
  });

  it('does not fuzzy-match a close name with a different share class', () => {
    const buy = integratedOperation(
      'buy',
      'SAMPLE WORLD GROWTH "A" (EUR)',
      'IE00B4L5Y983',
      'EUR',
      'CASH_BUY',
      '2021-09-01',
      2,
      100,
      200,
      200,
    );
    const result = mapToActivities({
      operations: [buy],
      cashMovements: [
        cash(
          'purchase',
          'purchase',
          '2021-09-01',
          -200,
          'SAMPLE WORLD GROWTH B',
        ),
      ],
      transfers: [],
      issues: [],
    });

    expect(result.diagnostics.mapper.matchedCashTrades).toBe(0);
    expect(result.groups.filter((group) => group.category === 'Unmatched BUY'))
      .toHaveLength(1);
  });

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

  it('keeps year-end outgoing legs as explicit non-importable boundary reviews', () => {
    const operations = [750, 1000, 200].map((amount, index) =>
      operation(
        `sell-${index}`,
        'AB SICAV I - SUSTAINA "A" (EUR) A',
        'SELL',
        '2021-12-31',
        amount / 10,
        amount,
      ),
    );
    const result = mapToActivities({
      operations,
      cashMovements: [],
      transfers: [],
      issues: [],
      parserDiagnostics: {
        operations: 3,
        transferOut: 3,
        transferIn: 0,
        cashBuys: 0,
        cashSells: 0,
        cashMovements: 0,
        statementTransfers: 0,
        issues: 0,
        operationsDateRange: {
          from: '2021-12-31',
          to: '2021-12-31',
        },
        statementDateRange: {
          from: '2021-01-01',
          to: '2021-12-31',
        },
      },
    });

    const reviews = result.groups.filter(
      (group) => group.category === 'Unmatched fund transfer operation',
    );
    expect(reviews).toHaveLength(3);
    expect(reviews.every((group) =>
      !group.importable &&
      group.reviewReason?.includes('report boundary') &&
      group.reviewReason?.includes('destination TRANSFER_IN/arrival leg'),
    )).toBe(true);
    expect(result.diagnostics.mapper.boundaryTransferReviews).toBe(3);
    expect(result.groups.some(
      (group) => group.category === 'SELL' ||
        group.category === 'Unmatched SELL',
    )).toBe(false);
  });

  it('pairs a buffered following-year arrival as a complete conversion', () => {
    const source = operation(
      'sell',
      'SAMPLE SOURCE FUND',
      'SELL',
      '2021-12-31',
      4,
      400,
    );
    const destination = operation(
      'buy',
      'SAMPLE DESTINATION FUND',
      'BUY',
      '2022-01-03',
      5,
      400,
    );
    const result = mapToActivities({
      operations: [source, destination],
      cashMovements: [],
      transfers: [
        transfer(
          'switch',
          source.fundName,
          destination.fundName,
          '2022-01-03',
          400,
        ),
      ],
      issues: [],
      parserDiagnostics: {
        operations: 2,
        transferOut: 1,
        transferIn: 1,
        cashBuys: 0,
        cashSells: 0,
        cashMovements: 0,
        statementTransfers: 1,
        issues: 0,
        operationsDateRange: {
          from: '2021-12-31',
          to: '2022-01-03',
        },
        statementDateRange: {
          from: '2021-12-31',
          to: '2022-01-03',
        },
      },
    });

    expect(result.groups.filter(
      (group) => group.category === 'Fund conversion',
    )).toHaveLength(1);
    expect(result.diagnostics.mapper.boundaryTransferReviews).toBe(0);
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

  it('uses reported EUR NAV and explicit EUR cash for an integrated purchase', () => {
    const buy = integratedOperation(
      'buy-eur',
      'SAMPLE EUR FUND',
      'IE00B4L5Y983',
      'EUR',
      'CASH_BUY',
      '2026-02-02',
      3.333,
      30.001,
      100,
      100,
    );
    const result = mapToActivities({
      operations: [buy],
      cashMovements: [
        cash('purchase-eur', 'purchase', '2026-02-02', -100, buy.fundName),
      ],
      transfers: [],
      issues: [],
    });

    expect(result.groups[0]?.activities[0]).toMatchObject({
      currency: 'EUR',
      quoteCcy: 'EUR',
      quantity: 3.333,
      unitPrice: 30.001,
      amount: 100,
      fxRate: 1,
    });
    expect(result.groups[0]?.activities[0]?.metadata).toMatchObject({
      operation: {
        sourceFormat: 'INTEGRATED_FUND_STATEMENT',
        reportedUnitPrice: 30.001,
        nativeCashAmount: 100,
        eurCashAmount: 100,
      },
    });
  });

  it('maps a USD purchase with native amount, reported NAV, and EUR/native FX', () => {
    const buy = integratedOperation(
      'buy-usd',
      'US ADVANTAGE "A" ACC',
      'LU0225737302',
      'USD',
      'CASH_BUY',
      '2026-02-03',
      10,
      10.1234,
      100,
      90,
    );
    const result = mapToActivities({
      operations: [buy],
      cashMovements: [
        cash('purchase-usd', 'purchase', '2026-02-03', -90, buy.fundName),
      ],
      transfers: [],
      issues: [],
    });

    expect(result.groups[0]?.activities[0]).toMatchObject({
      symbol: 'LU0225737302',
      currency: 'USD',
      quoteCcy: 'USD',
      unitPrice: 10.1234,
      amount: 100,
      fxRate: 0.9,
    });
    expect(result.groups[0]?.reviewDetails).toEqual(
      expect.arrayContaining([
        'Native amount: 100 USD',
        'EUR amount: 90 EUR',
        'Implied FX: 0.9 EUR per USD',
      ]),
    );
  });

  it('keeps a same-currency integrated conversion with identity metadata', () => {
    const source = integratedOperation(
      'out',
      'SAMPLE EUR SOURCE',
      'IE00B4L5Y983',
      'EUR',
      'TRANSFER_OUT',
      '2026-03-01',
      4,
      25,
      100,
      100,
    );
    const destination = integratedOperation(
      'in',
      'SAMPLE EUR DESTINATION',
      'IE00B3RBWM25',
      'EUR',
      'TRANSFER_IN',
      '2026-03-03',
      5,
      20,
      100,
      100,
    );
    const result = mapToActivities({
      operations: [source, destination],
      cashMovements: [],
      transfers: [
        transfer(
          'switch',
          source.fundName,
          destination.fundName,
          '2026-03-03',
          100,
        ),
      ],
      issues: [],
    });

    const conversion = result.groups.find(
      (group) => group.category === 'Fund conversion',
    )!;
    expect(conversion.importable).toBe(true);
    expect(conversion.activities).toHaveLength(2);
    expect(conversion.activities[0]?.metadata).toMatchObject({
      transfer: {
        operationFormat: 'INTEGRATED_FUND_STATEMENT',
        sourceIsin: 'IE00B4L5Y983',
        destinationIsin: 'IE00B3RBWM25',
        sourceFundCurrency: 'EUR',
        destinationFundCurrency: 'EUR',
      },
    });
  });

  it('records an opted-in USD fund in EUR so its switch becomes importable', () => {
    const buy = integratedOperation(
      'buy', 'US ADVANTAGE "A" ACC', 'LU0225737302', 'USD',
      'CASH_BUY', '2026-02-02', 10, 11, 110, 100,
    );
    const source = integratedOperation(
      'out', buy.fundName, 'LU0225737302', 'USD',
      'TRANSFER_OUT', '2026-03-01', 10, 10, 100, 90,
    );
    const destination = integratedOperation(
      'in', 'SAMPLE EUR DESTINATION', 'IE00B4L5Y983', 'EUR',
      'TRANSFER_IN', '2026-03-03', 4.5, 20, 90, 90,
    );
    const parsed = {
      operations: [buy, source, destination],
      cashMovements: [
        cash('purchase', 'purchase', '2026-02-02', -100, buy.fundName),
      ],
      transfers: [
        transfer('switch', source.fundName, destination.fundName, '2026-03-03', 90),
      ],
      issues: [],
    };
    const result = mapToActivities(
      recordFundsInEur(parsed, new Set([buy.fundIdentityKey!])),
    );
    const activities = result.groups.flatMap((group) => group.activities);

    expect(activities.map((activity) => activity.currency)).toEqual(['EUR', 'EUR', 'EUR']);
    expect(activities.find((activity) => activity.activityType === 'BUY')).toMatchObject({
      amount: 100,
      unitPrice: 10,
      fxRate: 1,
      quoteCcy: 'EUR',
      comment: expect.stringContaining('110 USD'),
    });
    expect(activities.find((activity) => activity.subtype === 'CONVERSION_OUT')?.comment)
      .toContain('100 USD');
    expect(activities.find((activity) => activity.subtype === 'CONVERSION_OUT')?.metadata)
      .toMatchObject({ originalCurrency: { currency: 'USD', amount: 100, unitPrice: 10 } });
    expect(result.diagnostics.mapper.blockedCrossCurrencyConversions).toBe(0);
    expect(recordFundsInEur(parsed, new Set()).operations).toEqual(parsed.operations);
  });

  it('blocks USD to EUR conversions as review-only candidates', () => {
    const source = integratedOperation(
      'out',
      'US ADVANTAGE "A" ACC',
      'LU0225737302',
      'USD',
      'TRANSFER_OUT',
      '2026-03-01',
      10,
      10,
      100,
      90,
    );
    const destination = integratedOperation(
      'in',
      'SAMPLE EUR DESTINATION',
      'IE00B4L5Y983',
      'EUR',
      'TRANSFER_IN',
      '2026-03-03',
      4.5,
      20,
      90,
      90,
    );
    const result = mapToActivities({
      operations: [source, destination],
      cashMovements: [],
      transfers: [
        transfer(
          'switch-cross',
          source.fundName,
          destination.fundName,
          '2026-03-03',
          90,
        ),
      ],
      issues: [],
    });

    const blocked = result.groups.find(
      (group) => group.category === 'Cross-currency fund conversion',
    )!;
    expect(blocked).toMatchObject({
      importable: false,
      activities: [],
    });
    expect(blocked.reviewReason).toContain(
      'same quote currency',
    );
    expect(result.diagnostics.mapper).toMatchObject({
      crossCurrencyConversionCandidates: 1,
      blockedCrossCurrencyConversions: 1,
      conversionMatches: 1,
      conversionActivities: 0,
    });
  });

  it('warns and blocks equivalent rows supplied in both operation formats', () => {
    const legacy = {
      ...operation(
        'legacy-1',
        'SAMPLE FUND',
        'BUY',
        '2026-04-02',
        2,
        100,
      ),
      kind: 'CASH_BUY' as const,
      operationLabel: 'SUSCRIPCIÓN',
      canonicalFingerprint: 'same-operation',
      sourceFormat: 'LEGACY_OPERATIONS' as const,
    };
    const integrated = {
      ...integratedOperation(
        'integrated-1',
        'SAMPLE FUND',
        'IE00B4L5Y983',
        'EUR',
        'CASH_BUY',
        '2026-04-02',
        2,
        50,
        100,
        100,
      ),
      canonicalFingerprint: 'same-operation',
    };
    const result = mapToActivities({
      operations: [legacy, integrated],
      cashMovements: [
        cash('purchase', 'purchase', '2026-04-02', -100, 'SAMPLE FUND'),
      ],
      transfers: [],
      issues: [],
    });

    expect(
      result.groups.filter(
        (group) => group.category === 'Cross-format duplicate operation',
      ),
    ).toHaveLength(2);
    expect(result.groups.some((group) => group.activities.length > 0)).toBe(false);
  });

  it('returns only blocking review groups for disjoint report periods', () => {
    const result = mapToActivities({
      operations: [
        {
          ...operation(
            'buy',
            'SAMPLE FUND',
            'BUY',
            '2021-04-02',
            2,
            100,
          ),
          kind: 'CASH_BUY',
          sourceFormat: 'INTEGRATED_FUND_STATEMENT',
        },
      ],
      cashMovements: [
        cash('purchase', 'purchase', '2026-04-02', -100, 'SAMPLE FUND'),
      ],
      transfers: [],
      issues: [{
        key: 'period-mismatch-disjoint',
        category: 'Report period mismatch',
        summary: 'Periods do not overlap.',
      }],
      parserDiagnostics: {
        operations: 1,
        transferOut: 0,
        transferIn: 0,
        cashBuys: 1,
        cashSells: 0,
        cashMovements: 1,
        statementTransfers: 0,
        issues: 1,
        periodCompatibility: 'DISJOINT',
      },
    });

    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]?.importable).toBe(false);
    expect(result.groups.flatMap((group) => group.activities)).toEqual([]);
  });
});
