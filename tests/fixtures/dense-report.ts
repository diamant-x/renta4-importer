import type {
  CashMovement,
  FundTransfer,
  OperationRow,
} from '../../src/parser/types';

function operation(
  key: string,
  fundName: string,
  direction: 'BUY' | 'SELL',
  date: string,
  amount: number,
  rowNumber: number,
): OperationRow {
  return {
    key,
    date,
    fundName,
    currencyConfirmed: true,
    direction,
    kind: direction === 'BUY' ? 'TRANSFER_IN' : 'TRANSFER_OUT',
    operationLabel: direction === 'BUY' ? 'T. ENTRADA (I)' : 'T. SALIDA (I)',
    quantity: 1,
    currencyGrossAmount: amount,
    grossAmount: amount,
    commission: 0,
    withholding: 0,
    rowNumber,
  };
}

export function denseTransferReport(count = 265) {
  const sources = Array.from({ length: count }, (_, index) =>
    operation(
      `source-${index}`,
      'IDENTICAL SOURCE FUND (EUR)',
      'SELL',
      `2026-10-${String(1 + (index % 5)).padStart(2, '0')}`,
      1000 + (index % 4) * 0.1,
      index + 10,
    ),
  );
  const destinations = Array.from({ length: count }, (_, index) => {
    const day = 5 + (index % 3);
    return operation(
      `destination-${index}`,
      `DESTINATION FUND ${index} (EUR)`,
      'BUY',
      `2026-10-${String(day).padStart(2, '0')}`,
      1000.3,
      count + index + 10,
    );
  });
  const transfers: FundTransfer[] = destinations.map((destination, index) => ({
    key: `transfer-${index}`,
    date: destination.date,
    destinationFund: destination.fundName,
    sourceFund: 'IDENTICAL SOURCE FUND (EUR)',
    amount: destination.grossAmount,
    rowNumber: index + 600,
  }));

  return {
    operations: [...sources, ...destinations],
    transfers,
    cashMovements: [] as CashMovement[],
    issues: [],
  };
}
