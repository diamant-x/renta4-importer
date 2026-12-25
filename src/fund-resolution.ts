import type { SymbolSearchResult } from '@wealthfolio/addon-sdk';
import type {
  ActivityDraft,
  ReviewGroup,
} from './parser/types';
import {
  isValidIsin,
  normalizeIsin,
  operationFundIdentity,
} from './fund-identity';
export { isValidIsin, normalizeIsin } from './fund-identity';

export type FundDecision =
  | { kind: 'isin'; isin: string }
  | { kind: 'asset'; assetId: string; symbol: string; isin: string };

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
  return !!decision.assetId.trim() && isValidIsin(decision.isin);
}

export function existingFundDecisionForIsin(
  results: SymbolSearchResult[],
  isin: string,
): FundDecision | undefined {
  if (!isValidIsin(isin)) return undefined;
  const normalizedIsin = normalizeIsin(isin);
  const matches = results.filter(
    (result) =>
      result.isExisting &&
      !!result.existingAssetId &&
      [result.canonicalSymbol, result.symbol]
        .filter((symbol): symbol is string => !!symbol)
        .some((symbol) => normalizeIsin(symbol) === normalizedIsin),
  );
  const assets = new Map(
    matches.map((result) => [result.existingAssetId!, result]),
  );
  if (assets.size !== 1) return undefined;
  const [assetId, result] = [...assets.entries()][0]!;
  return {
    kind: 'asset',
    assetId,
    isin: normalizedIsin,
    symbol: (result.canonicalSymbol ?? result.symbol).trim(),
  };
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
      metadata: {
        ...wealthfolioActivity.metadata,
        resolvedFund: {
          name: activity.symbolName,
          isin: decision!.isin,
          currency: activity.currency,
          existingAssetId: decision!.assetId,
        },
      },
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
    metadata: {
      ...wealthfolioActivity.metadata,
      resolvedFund: {
        name: activity.symbolName,
        isin: normalizeIsin(decision!.isin),
        currency: activity.currency,
      },
    },
    assetId: undefined,
    symbol: normalizeIsin(decision!.isin),
    quoteCcy: activity.quoteCcy ?? activity.currency ?? 'EUR',
    currency: activity.currency ?? activity.quoteCcy ?? 'EUR',
    quoteMode: 'MANUAL',
    instrumentType: 'EQUITY',
    exchangeMic: undefined,
    providerId: undefined,
    providerSymbol: undefined,
  };
}

export function decisionLabel(decision: FundDecision | undefined): string {
  if (!decisionIsValid(decision)) return 'Unresolved';
  return decision!.kind === 'isin'
    ? normalizeIsin(decision!.isin)
    : `${normalizeIsin(decision!.isin)} (existing asset)`;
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
      : `isin:${normalizeIsin(value.isin)}`;
  return Object.entries(decisions)
    .filter(([otherName, other]) =>
      otherName !== name && decisionIsValid(other) && key(other) === key(decision!),
    )
    .map(([otherName]) => otherName);
}
