import type { ActivityDraft, ReviewGroup } from './parser/types';

export type FundDecision =
  | { kind: 'isin'; isin: string }
  | { kind: 'symbol'; symbol: string }
  | { kind: 'asset'; assetId: string; symbol: string };

export type FundDecisions = Record<string, FundDecision>;

export function normalizeIsin(value: string): string {
  return value.trim().toUpperCase();
}

export function isValidIsin(value: string): boolean {
  const isin = normalizeIsin(value);
  if (!/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(isin)) return false;
  const digits = [...isin]
    .map((character) =>
      /[A-Z]/.test(character) ? String(character.charCodeAt(0) - 55) : character,
    )
    .join('');
  let sum = 0;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = Number(digits[index]);
    if ((digits.length - 1 - index) % 2 === 1) digit *= 2;
    sum += Math.floor(digit / 10) + digit % 10;
  }
  return sum % 10 === 0;
}

export function fundNames(operations: { fundName: string }[]): string[] {
  return [...new Set(operations.map((operation) => operation.fundName))]
    .sort((left, right) => left.localeCompare(right));
}

export function decisionIsValid(decision: FundDecision | undefined): boolean {
  if (!decision) return false;
  if (decision.kind === 'isin') return isValidIsin(decision.isin);
  if (decision.kind === 'symbol') return !!decision.symbol.trim();
  return !!decision.assetId.trim();
}

export function groupHasResolvedFunds(
  group: ReviewGroup,
  decisions: FundDecisions,
): boolean {
  return group.activities.every(
    (activity) => !activity.symbolName || decisionIsValid(decisions[activity.symbolName]),
  );
}

export function applyFundDecision(
  activity: ActivityDraft,
  decisions: FundDecisions,
): ActivityDraft {
  if (!activity.symbolName) return activity;
  const decision = decisions[activity.symbolName];
  if (!decisionIsValid(decision)) {
    throw new Error(`Resolve the fund "${activity.symbolName}" before importing.`);
  }
  if (decision!.kind === 'asset') {
    return {
      ...activity,
      symbol: '',
      assetId: decision!.assetId,
      exchangeMic: undefined,
      quoteCcy: undefined,
      instrumentType: undefined,
      quoteMode: undefined,
      providerId: undefined,
      providerSymbol: undefined,
    };
  }
  return {
    ...activity,
    assetId: undefined,
    symbol: decision!.kind === 'isin'
      ? normalizeIsin(decision!.isin)
      : decision!.symbol.trim(),
    quoteCcy: 'EUR',
    quoteMode: 'MANUAL',
    instrumentType: 'EQUITY',
    exchangeMic: undefined,
    providerId: undefined,
    providerSymbol: undefined,
  };
}

export function decisionLabel(decision: FundDecision | undefined): string {
  if (!decisionIsValid(decision)) return 'Unresolved';
  if (decision!.kind === 'isin') return normalizeIsin(decision!.isin);
  if (decision!.kind === 'symbol') return decision!.symbol.trim();
  return `${decision!.symbol || 'Existing asset'} (existing asset)`;
}

export function sharedDecisionNames(
  name: string,
  decisions: FundDecisions,
): string[] {
  const decision = decisions[name];
  if (!decisionIsValid(decision)) return [];
  const key = (value: FundDecision): string =>
    value.kind === 'asset'
      ? `asset:${value.assetId.trim()}`
      : `symbol:${(value.kind === 'isin' ? value.isin : value.symbol).trim().toUpperCase()}`;
  return Object.entries(decisions)
    .filter(([otherName, other]) =>
      otherName !== name && decisionIsValid(other) && key(other) === key(decision!),
    )
    .map(([otherName]) => otherName);
}
