import type { ActivityImport } from '@wealthfolio/addon-sdk';

function eligible(row: ActivityImport): boolean {
  return row.isValid && !row.duplicateOfId && row.duplicateOfLineNumber == null;
}

export function selectValidatedActivities(rows: ActivityImport[]): ActivityImport[] {
  return rows.filter((row) => {
    if (!eligible(row)) return false;
    if (!row.sourceGroupId) return true;
    const pair = rows.filter((other) => other.sourceGroupId === row.sourceGroupId);
    return pair.length === 2 && pair.every(eligible) &&
      pair.some((other) => other.subtype === 'CONVERSION_IN') &&
      pair.some((other) => other.subtype === 'CONVERSION_OUT');
  });
}
