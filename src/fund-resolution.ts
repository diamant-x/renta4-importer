import type { ActivityDraft, ReviewGroup } from './parser/types';
import {
  isValidIsin,
  normalizeIsin,
  operationFundIdentity,
} from './fund-identity';
export { isValidIsin, normalizeIsin } from './fund-identity';

export type FundDecision =
  | { kind: 'isin'; isin: string }
  | { kind: 'symbol'; symbol: string }
  | { kind: 'asset'; assetId: string; symbol: string };

export type FundDecisions = Record<string, FundDecision>;

export function fundNames(operations: { fundName: string }[]): string[] {
  return [...new Set(operations.map((operation) => operation.fundName))]
    .sort((left, right) => left.localeCompare(right));
}

export type FundActivityDraft = ActivityDraft & {
  fundIdentity?: ReturnType<typeof operationFundIdentity>;
};

export function fundActivityKey(activity: FundActivityDraft): string | undefined {
  return activity.fundIdentity?.key ?? activity.symbolName;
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
    (activity) =>
      !activity.symbolName ||
      decisionIsValid(decisions[fundActivityKey(activity) ?? '']),
  );
}

export function applyFundDecision(
  activity: FundActivityDraft,
  decisions: FundDecisions,
): ActivityDraft {
  if (!activity.symbolName) return activity;
  const { fundIdentity, ...wealthfolioActivity } = activity;
  const decision = decisions[fundActivityKey(activity) ?? ''];
  if (!decisionIsValid(decision)) {
    throw new Error(`Resolve the fund "${activity.symbolName}" before importing.`);
  }
  if (decision!.kind === 'asset') {
    return {
      ...wealthfolioActivity,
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
    ...wealthfolioActivity,
    assetId: undefined,
    symbol: decision!.kind === 'isin'
      ? normalizeIsin(decision!.isin)
      : decision!.symbol.trim(),
    quoteCcy: activity.quoteCcy ?? 'EUR',
    currency: activity.currency ?? 'EUR',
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
