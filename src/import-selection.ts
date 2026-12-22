import type { ActivityImport } from '@wealthfolio/addon-sdk';

function eligible(row: ActivityImport): boolean {
  return row.isValid && !row.duplicateOfId && row.duplicateOfLineNumber == null;
}

function isZeroOrAbsent(value: ActivityImport['amount']): boolean {
  return value == null || Number(value) === 0;
}

function dateValue(value: ActivityImport['date']): string | undefined {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString().slice(0, 10);
  }
  return value;
}

function isSafeConversionPair(pair: ActivityImport[]): boolean {
  const [left, right] = pair;
  if (!left || !right || !pair.every(eligible)) return false;
  const hasOut = pair.filter((row) => row.subtype === 'CONVERSION_OUT').length === 1;
  const hasIn = pair.filter((row) => row.subtype === 'CONVERSION_IN').length === 1;
  const leftDate = dateValue(left.date);
  const rightDate = dateValue(right.date);
  const leftCurrency = left.currency?.trim().toUpperCase();
  const rightCurrency = right.currency?.trim().toUpperCase();

  return (
    hasOut &&
    hasIn &&
    pair.every(
      (row) =>
        row.activityType === 'ADJUSTMENT' &&
        isZeroOrAbsent(row.amount) &&
        isZeroOrAbsent(row.unitPrice) &&
        isZeroOrAbsent(row.fee) &&
        isZeroOrAbsent(row.tax),
    ) &&
    !!leftDate &&
    leftDate === rightDate &&
    !!left.accountId &&
    left.accountId === right.accountId &&
    !!leftCurrency &&
    leftCurrency === rightCurrency
  );
}

export function mergeValidatedActivity(
  original: ActivityImport | undefined,
  validated: ActivityImport,
): ActivityImport {
  return {
    ...original,
    ...validated,
    metadata:
      validated.metadata || original?.metadata
        ? { ...validated.metadata, ...original?.metadata }
        : undefined,
    comment: validated.comment ?? original?.comment,
    isDraft: validated.isDraft || !!original?.isDraft,
  };
}

export function selectValidatedActivities(rows: ActivityImport[]): ActivityImport[] {
  return rows.filter((row) => {
    if (!eligible(row)) return false;
    if (!row.sourceGroupId) return true;
    const pair = rows.filter((other) => other.sourceGroupId === row.sourceGroupId);
    return pair.length === 2 && isSafeConversionPair(pair);
  });
}
