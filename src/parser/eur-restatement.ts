import { operationFundIdentity } from '../fund-identity';
import type { FundIdentity, OperationRow, ParsedWorkbooks } from './types';

export function canRecordInEur(identity: FundIdentity): boolean {
  return (
    identity.sourceFormat === 'INTEGRATED_FUND_STATEMENT' &&
    identity.fundCurrency !== 'EUR'
  );
}

/** Restates the chosen foreign-currency funds with the broker-reported EUR cash. */
export function recordFundsInEur(
  parsed: ParsedWorkbooks,
  fundKeys: ReadonlySet<string>,
): ParsedWorkbooks {
  const restate = (operation: OperationRow): OperationRow => {
    const identity = operationFundIdentity(operation);
    const { eurCashAmount, nativeCashAmount } = operation;
    if (
      !fundKeys.has(identity.key) ||
      !canRecordInEur(identity) ||
      eurCashAmount === undefined ||
      nativeCashAmount === undefined
    ) {
      return operation;
    }
    return {
      ...operation,
      // Keep the broker identity so fund decisions still apply.
      fundIdentityKey: identity.key,
      fundCurrency: 'EUR',
      currencyGrossAmount: eurCashAmount,
      nativeCashAmount: eurCashAmount,
      reportUnitPrice: Number((eurCashAmount / operation.quantity).toFixed(10)),
      fxRate: 1,
      originalCurrency: {
        currency: identity.fundCurrency,
        amount: nativeCashAmount,
        unitPrice: operation.reportUnitPrice,
        fxRate: operation.fxRate,
      },
    };
  };
  return { ...parsed, operations: parsed.operations.map(restate) };
}
