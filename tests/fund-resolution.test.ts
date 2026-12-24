import { describe, expect, it } from 'vitest';
import {
  applyFundDecision,
  decisionIsValid,
  fundDecisionForSearchResult,
  fundNames,
  fundSearchCandidates,
  groupHasResolvedFunds,
  isValidIsin,
  mergeFundSymbolMappings,
  savedFundDecisionForSearchResults,
  sharedDecisionNames,
  uniqueCurrencyFundSearchResult,
} from '../src/fund-resolution';
import { selectValidatedActivities } from '../src/import-selection';
import {
  fundAliasSimilarity,
  normalizeFundAlias,
  uniqueFundIdentities,
} from '../src/fund-identity';
import type { ActivityDraft, OperationRow, ReviewGroup } from '../src/parser/types';
import type { SymbolSearchResult } from '@wealthfolio/addon-sdk';

const source: ActivityDraft = {
  activityType: 'ADJUSTMENT',
  subtype: 'CONVERSION_OUT',
  symbol: 'R4-SOURCE',
  symbolName: 'EXAMPLE FUND "A" (EUR)',
  sourceRecordId: 'source',
  sourceGroupId: 'conversion',
  date: '2026-03-03',
  currency: 'EUR',
  quoteCcy: 'EUR',
  quoteMode: 'MANUAL',
  instrumentType: 'EQUITY',
  fee: 0,
  tax: 0,
  isValid: true,
  isDraft: false,
};
const destination: ActivityDraft = {
  ...source,
  subtype: 'CONVERSION_IN',
  symbol: 'R4-DESTINATION',
  symbolName: 'EXAMPLE FUND "B" (EUR)',
  sourceRecordId: 'destination',
};
const conversion: ReviewGroup = {
  id: 'conversion',
  date: '2026-03-03',
  category: 'Fund conversion',
  summary: 'Example',
  activities: [source, destination],
  isDraft: false,
  importable: true,
};

describe('fund identity decisions', () => {
  it('canonicalizes quotes and embedded currency markers without losing fund suffixes', () => {
    const pairs = [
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
        'POLAR-CAP GLB INSURANCE “E” (USD): A',
        'POLAR CAP GLB INSURANCE E (USD) A',
      ],
    ];

    for (const [left, right] of pairs) {
      expect(normalizeFundAlias(left!)).toBe(normalizeFundAlias(right!));
    }
    expect(normalizeFundAlias('THREADNEEDLE (LUX) GLOBAL'))
      .toContain('lux');
  });

  it('scores broker abbreviations while rejecting distinct share classes', () => {
    const aliases = [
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
    ];

    for (const [operationName, movementName] of aliases) {
      expect(fundAliasSimilarity(operationName!, movementName!).score)
        .toBeGreaterThanOrEqual(0.72);
    }
    expect(
      fundAliasSimilarity(
        'SEILERN WORLD GROWTH "A" (EUR)',
        'SEILERN WORLD GROWTH B (EUR)',
      ).score,
    ).toBe(0);
  });

  it('keeps distinct share classes and exact labels instead of merging lookalikes', () => {
    expect(fundNames([
      { fundName: 'Example "A" (EUR)' },
      { fundName: 'Example "B" (EUR)' },
      { fundName: 'Example "A" (EUR)' },
      { fundName: 'Example "A" (USD)' },
    ])).toEqual(['Example "A" (EUR)', 'Example "A" (USD)', 'Example "B" (EUR)']);
  });

  it('validates ISIN syntax and check digit without claiming fund identity', () => {
    expect(isValidIsin(' ie00b4l5y983 ')).toBe(true);
    expect(isValidIsin('IE00B4L5Y984')).toBe(false);
    expect(isValidIsin('123456789012')).toBe(false);
    expect(decisionIsValid({ kind: 'symbol', symbol: '  ' })).toBe(false);
    expect(decisionIsValid({ kind: 'asset', assetId: ' ', symbol: 'EX' })).toBe(false);
  });

  it('blocks both conversion legs until resolved and leaves cash activities independent', () => {
    const decisions = {
      [source.symbolName!]: { kind: 'isin' as const, isin: 'ie00b4l5y983' },
    };
    expect(groupHasResolvedFunds(conversion, decisions)).toBe(false);
    expect(() => applyFundDecision(destination, decisions)).toThrow('Resolve the fund');
    expect(groupHasResolvedFunds({
      ...conversion,
      activities: [{ ...source, activityType: 'DEPOSIT', symbolName: undefined }],
    }, {})).toBe(true);
  });

  it('uses the ISIN as a manual symbol and an existing asset by opaque ID', () => {
    const decisions = {
      [source.symbolName!]: { kind: 'isin' as const, isin: 'ie00b4l5y983' },
      [destination.symbolName!]: { kind: 'asset' as const, assetId: 'opaque-asset-id', symbol: 'EX' },
    };
    expect(groupHasResolvedFunds(conversion, decisions)).toBe(true);
    const out = applyFundDecision(source, decisions);
    const incoming = applyFundDecision(destination, decisions);
    expect(out).toMatchObject({
      symbol: 'IE00B4L5Y983', quoteMode: 'MANUAL', instrumentType: 'EQUITY',
      symbolName: source.symbolName, sourceRecordId: 'source',
    });
    expect(out.assetId).toBeUndefined();
    expect(incoming).toMatchObject({ symbol: '', assetId: 'opaque-asset-id', sourceRecordId: 'destination' });
    expect(incoming.quoteMode).toBeUndefined();
    expect(selectValidatedActivities([
      { ...out, accountId: 'account' },
      { ...incoming, accountId: 'account' },
    ])).toHaveLength(2);
  });

  it('applies custom symbols to every activity while retaining different fund identities', () => {
    const decisions = { [source.symbolName!]: { kind: 'symbol' as const, symbol: ' MY-FUND ' } };
    const activities = [source, { ...source, sourceRecordId: 'another' }]
      .map((activity) => applyFundDecision(activity, decisions));
    expect(activities.map((activity) => activity.symbol)).toEqual(['MY-FUND', 'MY-FUND']);
    expect(activities.map((activity) => activity.sourceRecordId)).toEqual(['source', 'another']);
  });

  it('warns when distinct broker labels were assigned the same identity', () => {
    const decisions = {
      first: { kind: 'isin' as const, isin: 'IE00B4L5Y983' },
      second: { kind: 'symbol' as const, symbol: 'ie00b4l5y983' },
      third: { kind: 'asset' as const, assetId: 'other', symbol: 'x' },
    };
    expect(sharedDecisionNames('first', decisions)).toEqual(['second']);
    expect(sharedDecisionNames('third', decisions)).toEqual([]);
  });

  it('keeps identical names with different ISINs and currencies as distinct identities', () => {
    const identities = uniqueFundIdentities([
      {
        sourceFormat: 'INTEGRATED_FUND_STATEMENT',
        fundName: 'SAMPLE FUND "A"',
        fundIsin: 'IE00B4L5Y983',
        fundCurrency: 'EUR',
        date: '2026-01-01',
      },
      {
        sourceFormat: 'INTEGRATED_FUND_STATEMENT',
        fundName: 'SAMPLE FUND "A"',
        fundIsin: 'IE00B3RBWM25',
        fundCurrency: 'EUR',
        date: '2026-01-02',
      },
      {
        sourceFormat: 'INTEGRATED_FUND_STATEMENT',
        fundName: 'SAMPLE FUND "A"',
        fundIsin: 'IE00B3RBWM25',
        fundCurrency: 'EUR',
        date: '2026-01-03',
      },
    ] as OperationRow[]);

    expect(identities).toHaveLength(2);
    expect(identities.map(({ fundIsin }) => fundIsin)).toEqual(
      expect.arrayContaining(['IE00B4L5Y983', 'IE00B3RBWM25']),
    );
  });

  it('applies ISIN and existing-asset decisions by identity without rewriting USD quote currency', () => {
    const fundIdentity = {
      key: 'INTEGRATED_FUND_STATEMENT|LU0225737302|USD',
      fundName: 'US ADVANTAGE "A" ACC',
      fundIsin: 'LU0225737302',
      fundCurrency: 'USD',
      sourceFormat: 'INTEGRATED_FUND_STATEMENT' as const,
    };
    const activity = {
      ...source,
      symbol: 'LU0225737302',
      symbolName: fundIdentity.fundName,
      currency: 'USD',
      quoteCcy: 'USD',
      fundIdentity,
    };
    const manual = applyFundDecision(activity, {
      [fundIdentity.key]: {
        kind: 'isin',
        isin: fundIdentity.fundIsin,
      },
    });
    expect(manual).toMatchObject({
      symbol: 'LU0225737302',
      currency: 'USD',
      quoteCcy: 'USD',
    });
    expect('fundIdentity' in manual).toBe(false);

    const existing = applyFundDecision(activity, {
      [fundIdentity.key]: {
        kind: 'asset',
        assetId: 'existing-usd-asset',
        symbol: 'EXISTING',
      },
    });
    expect(existing).toMatchObject({
      symbol: '',
      assetId: 'existing-usd-asset',
    });
    expect(existing.quoteMode).toBeUndefined();
  });

  it('preserves Wealthfolio provider metadata for a selected market result', () => {
    const result = {
      ...searchResult('FUND-X', 'EUR'),
      canonicalSymbol: 'FUND-X',
      canonicalExchangeMic: 'XLON',
      providerId: 'yahoo',
      providerSymbol: 'FUND-X.L',
    };
    const decision = fundDecisionForSearchResult(result);
    expect(decision).toMatchObject({
      kind: 'market',
      symbol: 'FUND-X',
      exchangeMic: 'XLON',
      providerId: 'yahoo',
      providerSymbol: 'FUND-X.L',
    });
    expect(applyFundDecision(source, {
      [source.symbolName!]: decision,
    })).toMatchObject({
      symbol: 'FUND-X',
      quoteMode: 'MARKET',
      exchangeMic: 'XLON',
      providerId: 'yahoo',
      providerSymbol: 'FUND-X.L',
    });
  });

  it('prefers same-currency Wealthfolio results and ignores an unchanged ISIN result', () => {
    const results = [
      searchResult('FUND-USD', 'USD', 99),
      searchResult('IE00B4L5Y983', 'EUR', 100),
      searchResult('FUND-EUR', 'EUR', 80),
    ];
    expect(fundSearchCandidates(results, 'IE00B4L5Y983', 'EUR').map(
      (result) => result.symbol,
    )).toEqual(['FUND-EUR', 'FUND-USD']);
    expect(uniqueCurrencyFundSearchResult(
      results,
      'IE00B4L5Y983',
      'EUR',
    )?.symbol).toBe('FUND-EUR');
    expect(uniqueCurrencyFundSearchResult(
      [
        searchResult('FUND-A', 'EUR'),
        searchResult('FUND-B', 'EUR'),
      ],
      'IE00B4L5Y983',
      'EUR',
    )).toBeUndefined();
  });

  it('uses an existing Wealthfolio asset by opaque ID', () => {
    const result = {
      ...searchResult('FUND-EUR', 'EUR'),
      isExisting: true,
      existingAssetId: 'wealthfolio-asset',
    };
    expect(fundDecisionForSearchResult(result)).toEqual({
      kind: 'asset',
      assetId: 'wealthfolio-asset',
      symbol: 'FUND-EUR',
    });
  });

  it('merges only current source ISIN mappings and preserves unrelated accounts mapping data', () => {
    const identities = [
      {
        key: 'mapped',
        fundName: 'Mapped Fund',
        fundIsin: 'IE00B4L5Y983',
        fundCurrency: 'EUR',
        sourceFormat: 'INTEGRATED_FUND_STATEMENT' as const,
      },
      {
        key: 'fallback',
        fundName: 'Custom Fund',
        fundIsin: 'IE00B3RBWM25',
        fundCurrency: 'EUR',
        sourceFormat: 'INTEGRATED_FUND_STATEMENT' as const,
      },
    ];
    expect(mergeFundSymbolMappings(
      {
        IE00B4L5Y983: 'OLD',
        IE00B3RBWM25: 'STALE',
        OTHER: 'KEEP',
      },
      identities,
      {
        mapped: { kind: 'market', symbol: 'FUND-EUR' },
        fallback: { kind: 'isin', isin: 'IE00B3RBWM25' },
      },
    )).toEqual({
      IE00B4L5Y983: 'FUND-EUR',
      OTHER: 'KEEP',
    });
  });

  it('recovers a saved existing-asset mapping when Wealthfolio resolves its symbol uniquely', () => {
    const existing = {
      ...searchResult('FUND-EUR', 'EUR'),
      isExisting: true,
      existingAssetId: 'existing-fund',
    };
    expect(savedFundDecisionForSearchResults(
      [existing, searchResult('FUND-EUR', 'USD')],
      'FUND-EUR',
      'EUR',
    )).toEqual({
      kind: 'asset',
      assetId: 'existing-fund',
      symbol: 'FUND-EUR',
    });
    expect(savedFundDecisionForSearchResults(
      [searchResult('FUND-EUR', 'EUR'), searchResult('FUND-EUR', 'USD')],
      'FUND-EUR',
      'EUR',
    )).toEqual(expect.objectContaining({
      kind: 'market',
      symbol: 'FUND-EUR',
      quoteCcy: 'EUR',
    }));
  });
});

function searchResult(
  symbol: string,
  currency: string,
  score = 1,
): SymbolSearchResult {
  return {
    exchange: 'Exchange',
    currency,
    shortName: symbol,
    quoteType: 'MUTUALFUND',
    symbol,
    index: '',
    score,
    typeDisplay: 'Fund',
    longName: `${symbol} Fund`,
  };
}
