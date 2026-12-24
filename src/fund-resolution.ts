import type { SymbolSearchResult } from '@wealthfolio/addon-sdk';
import type {
  ActivityDraft,
  FundIdentity,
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
  | { kind: 'symbol'; symbol: string }
  | {
      kind: 'market';
      symbol: string;
      exchangeMic?: string;
      quoteCcy?: string;
      providerId?: string;
      providerSymbol?: string;
    }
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
  if (decision.kind === 'symbol' || decision.kind === 'market') {
    return !!decision.symbol.trim();
  }
  return !!decision.assetId.trim();
}

export function fundSearchCandidates(
  results: SymbolSearchResult[],
  sourceIsin: string,
  sourceCurrency: string,
): SymbolSearchResult[] {
  const normalizedIsin = normalizeIsin(sourceIsin);
  const normalizedCurrency = sourceCurrency.trim().toUpperCase();
  return results
    .filter((result) => {
      const symbol = (result.canonicalSymbol ?? result.symbol).trim();
      if (!symbol) return false;
      const isExisting = result.isExisting && result.existingAssetId;
      return isExisting || normalizeIsin(symbol) !== normalizedIsin;
    })
    .sort((left, right) => {
      const leftCurrency = left.currency?.trim().toUpperCase();
      const rightCurrency = right.currency?.trim().toUpperCase();
      const currencyDifference =
        Number(rightCurrency === normalizedCurrency) -
        Number(leftCurrency === normalizedCurrency);
      return currencyDifference || right.score - left.score;
    });
}

export function uniqueCurrencyFundSearchResult(
  results: SymbolSearchResult[],
  sourceIsin: string,
  sourceCurrency: string,
): SymbolSearchResult | undefined {
  const currency = sourceCurrency.trim().toUpperCase();
  if (!currency) return undefined;
  const matches = fundSearchCandidates(results, sourceIsin, sourceCurrency)
    .filter((result) => result.currency?.trim().toUpperCase() === currency);
  return matches.length === 1 ? matches[0] : undefined;
}

export function fundDecisionForSearchResult(
  result: SymbolSearchResult,
): FundDecision {
  const symbol = (result.canonicalSymbol ?? result.symbol).trim();
  if (result.isExisting && result.existingAssetId) {
    return {
      kind: 'asset',
      assetId: result.existingAssetId,
      symbol,
    };
  }
  return {
    kind: 'market',
    symbol,
    exchangeMic: result.canonicalExchangeMic ?? result.exchangeMic,
    quoteCcy: result.currency,
    providerId: result.providerId,
    providerSymbol: result.providerSymbol,
  };
}

export function savedFundDecisionForSearchResults(
  results: SymbolSearchResult[],
  savedSymbol: string,
  sourceCurrency: string,
): FundDecision | undefined {
  const normalizedSymbol = savedSymbol.trim().toUpperCase();
  const normalizedCurrency = sourceCurrency.trim().toUpperCase();
  const exact = results.filter((result) =>
    [result.canonicalSymbol, result.symbol]
      .filter(Boolean)
      .some((symbol) => symbol!.trim().toUpperCase() === normalizedSymbol),
  );
  const existing = exact.filter(
    (result) => result.isExisting && result.existingAssetId,
  );
  if (existing.length === 1) return fundDecisionForSearchResult(existing[0]!);
  const sameCurrency = exact.filter(
    (result) =>
      normalizedCurrency &&
      result.currency?.trim().toUpperCase() === normalizedCurrency,
  );
  if (sameCurrency.length === 1) {
    return fundDecisionForSearchResult(sameCurrency[0]!);
  }
  return exact.length === 1 ? fundDecisionForSearchResult(exact[0]!) : undefined;
}

export function mergeFundSymbolMappings(
  existing: Record<string, string>,
  identities: FundIdentity[],
  decisions: FundDecisions,
): Record<string, string> {
  const symbolMappings = { ...existing };
  for (const identity of identities) {
    if (!identity.fundIsin || !isValidIsin(identity.fundIsin)) continue;
    const isin = normalizeIsin(identity.fundIsin);
    delete symbolMappings[isin];
    const decision = decisions[identity.key];
    if (
      (decision?.kind === 'market' || decision?.kind === 'asset') &&
      normalizeIsin(decision.symbol) !== isin
    ) {
      symbolMappings[isin] = decision.symbol.trim();
    }
  }
  return symbolMappings;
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
  if (decision!.kind === 'market') {
    return {
      ...wealthfolioActivity,
      assetId: undefined,
      symbol: decision!.symbol.trim(),
      quoteCcy:
        decision!.quoteCcy ??
        activity.quoteCcy ??
        activity.currency ??
        'EUR',
      currency: activity.currency ?? 'EUR',
      quoteMode: 'MARKET',
      instrumentType: undefined,
      exchangeMic: decision!.exchangeMic,
      providerId: decision!.providerId,
      providerSymbol: decision!.providerSymbol,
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
  if (decision!.kind === 'symbol' || decision!.kind === 'market') {
    return decision!.symbol.trim();
  }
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
      : `symbol:${(value.kind === 'isin' ? value.isin : value.symbol)
          .trim()
          .toUpperCase()}`;
  return Object.entries(decisions)
    .filter(([otherName, other]) =>
      otherName !== name && decisionIsValid(other) && key(other) === key(decision!),
    )
    .map(([otherName]) => otherName);
}
