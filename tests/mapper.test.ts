import { describe, expect, it } from 'vitest';
import { mapToActivities } from '../src/parser/mapper';
import type {
  CashMovement,
  FundTransfer,
  OperationRow,
} from '../src/parser/types';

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
    operationLabel: direction === 'BUY' ? 'T. ENTRADA (I)' : 'T. SALIDA (I)',
    quantity,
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
  it('creates a paired conversion only when both operation legs uniquely match', () => {
    const result = mapToActivities({
      operations: [
        operation('sell-1', 'SAMPLE FUND ALPHA', 'SELL', '2026-03-01', 4, 400),
        operation('buy-1', 'SAMPLE FUND BETA', 'BUY', '2026-03-02', 8, 400),
      ],
      cashMovements: [],
      transfers: [
        transfer('switch-1', 'SAMPLE FUND ALPHA', 'SAMPLE FUND BETA', '2026-03-02', 400),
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
    expect(conversion.activities[0]?.sourceGroupId).toBe(
      conversion.activities[1]?.sourceGroupId,
    );
    expect(result.groups).toHaveLength(1);
  });

  it('derives price from reported units and amount and maps cash charges separately', () => {
    const result = mapToActivities({
      operations: [
        { ...operation('buy-1', 'SAMPLE FUND ALPHA', 'BUY', '2026-04-02', 2, 250), operationLabel: 'SUSCRIPCIÓN' },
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

  it('reconciles ordinary transfer-labelled operation rows by parsed direction', () => {
    const result = mapToActivities({
      operations: [
        operation('buy-1', 'SAMPLE FUND ALPHA (EUR)', 'BUY', '2026-04-02', 2, 250),
        operation('sell-1', 'SAMPLE FUND ALPHA (EUR)', 'SELL', '2026-04-04', 1, 125),
      ],
      cashMovements: [
        cash('purchase-1', 'purchase', '2026-04-02', -250, 'SAMPLE FUND ALPHA (EUR)'),
        cash('sale-1', 'sale', '2026-04-04', 125, 'SAMPLE FUND ALPHA (EUR)'),
      ],
      transfers: [],
      issues: [],
    });

    expect(result.groups.map((group) => group.category)).toEqual(['BUY', 'SELL']);
    expect(result.groups.every((group) => group.importable && !group.isDraft)).toBe(true);
  });

  it('does not broaden cash matching to unrelated operation labels', () => {
    const result = mapToActivities({
      operations: [{
        ...operation('buy-1', 'SAMPLE FUND ALPHA (EUR)', 'BUY', '2026-04-02', 2, 250),
        operationLabel: 'AJUSTE DE ENTRADA',
      }],
      cashMovements: [
        cash('purchase-1', 'purchase', '2026-04-02', -250, 'SAMPLE FUND ALPHA (EUR)'),
      ],
      transfers: [],
      issues: [],
    });

    expect(result.groups.find((group) => group.id === 'buy-1')?.isDraft).toBe(true);
  });

  it('distinguishes an EUR confirmation warning from a cash reconciliation warning', () => {
    const result = mapToActivities({
      operations: [{
        ...operation('buy-1', 'SAMPLE FUND ALPHA', 'BUY', '2026-04-02', 2, 250),
        currencyConfirmed: false,
      }],
      cashMovements: [
        cash('purchase-1', 'purchase', '2026-04-02', -250, 'SAMPLE FUND ALPHA'),
      ],
      transfers: [],
      issues: [],
    });

    const buy = result.groups.find((group) => group.id === 'buy-1')!;
    expect(buy.category).toBe('BUY currency review');
    expect(buy.isDraft).toBe(true);
    expect(buy.reviewReason).toContain('does not explicitly identify the fund currency as EUR');
    expect(buy.reviewReason).not.toContain('no unique matching cash movement');
  });

  it('keeps duplicate same-day candidates as separate drafts and blocks unmatched cash trades', () => {
    const result = mapToActivities({
      operations: [
        operation('buy-a', 'SAMPLE FUND ALPHA', 'BUY', '2026-05-02', 2, 200),
        operation('buy-b', 'SAMPLE FUND ALPHA', 'BUY', '2026-05-02', 2, 200),
      ],
      cashMovements: [
        cash('purchase-a', 'purchase', '2026-05-02', -200, 'SAMPLE FUND ALPHA'),
      ],
      transfers: [],
      issues: [],
    });

    expect(result.groups.filter((group) => group.isDraft)).toHaveLength(2);
    expect(result.groups.filter((group) => group.category === 'Unmatched fund cash movement'))
      .toHaveLength(1);
    expect(result.groups.every((group) => group.id !== 'buy-a' || group.importable)).toBe(
      true,
    );
  });

  it('does not make up quantities when a transfer leg is ambiguous', () => {
    const result = mapToActivities({
      operations: [
        operation('sell-a', 'SAMPLE FUND ALPHA', 'SELL', '2026-06-02', 2, 200),
        operation('sell-b', 'SAMPLE FUND ALPHA', 'SELL', '2026-06-02', 2, 200),
        operation('buy-a', 'SAMPLE FUND BETA', 'BUY', '2026-06-02', 4, 200),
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
    expect(result.groups.some((group) => group.category === 'Fund conversion')).toBe(
      false,
    );
    expect(result.groups.filter((group) => group.isDraft)).toHaveLength(3);
    expect(result.groups.filter((group) =>
      group.category.startsWith('Unresolved fund transfer')).every(
        (group) => !group.importable,
      ),
    ).toBe(true);
  });

  it('does not double-count trade commission or treat a transfer entry as a cash subscription', () => {
    const result = mapToActivities({
      operations: [{
        ...operation('buy-a', 'SAMPLE FUND ALPHA', 'BUY', '2025-01-03', 5, 250),
        commission: 2,
      }],
      cashMovements: [
        cash('purchase-a', 'purchase', '2025-01-03', -250, 'SAMPLE FUND ALPHA'),
      ],
      transfers: [],
      issues: [],
    });
    const trade = result.groups.find((group) => group.id === 'buy-a')!;
    expect(trade.isDraft).toBe(true);
    expect(trade.activities[0]?.fee).toBe(2);
    expect(result.groups.filter((group) => group.category === 'FEE')).toHaveLength(0);
  });

  it('leaves repeated identical source records visible but non-importable', () => {
    const result = mapToActivities({
      operations: [
        operation('operation-abc-1', 'SAMPLE FUND ALPHA', 'BUY', '2025-02-02', 3, 300),
        operation('operation-abc-2', 'SAMPLE FUND ALPHA', 'BUY', '2025-02-02', 3, 300),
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

  it('does not discard ineligible competing transfer legs before checking ambiguity', () => {
    const result = mapToActivities({
      operations: [
        operation('sell-a', 'SAMPLE FUND ALPHA', 'SELL', '2025-03-03', 2, 200),
        { ...operation('sell-b', 'SAMPLE FUND ALPHA', 'SELL', '2025-03-03', 2, 200), currencyConfirmed: false },
        operation('buy-a', 'SAMPLE FUND BETA', 'BUY', '2025-03-04', 4, 200),
      ],
      cashMovements: [],
      transfers: [
        transfer('switch-1', 'SAMPLE FUND ALPHA', 'SAMPLE FUND BETA', '2025-03-04', 200),
      ],
      issues: [],
    });
    expect(result.groups.find((group) => group.id === 'switch-1')?.importable).toBe(false);
    expect(result.groups.some((group) => group.category === 'Fund conversion')).toBe(false);
    expect(result.groups.filter((group) =>
      group.category.startsWith('Unresolved fund transfer')).every(
        (group) => !group.importable,
      ),
    ).toBe(true);
  });
});
