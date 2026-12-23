import { describe, expect, it, vi } from 'vitest';
import {
  applyFundDecision,
  decisionIsValid,
  fundNames,
  groupHasResolvedFunds,
  isValidIsin,
  sharedDecisionNames,
} from '../src/fund-resolution';
import { FUNDFACTS_SECRET, parseFundFactsResults, searchFundFacts } from '../src/fund-search';
import { selectValidatedActivities } from '../src/import-selection';
import {
  fundAliasSimilarity,
  normalizeFundAlias,
  uniqueFundIdentities,
} from '../src/fund-identity';
import type { ActivityDraft, OperationRow, ReviewGroup } from '../src/parser/types';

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
});

describe('FundFacts search', () => {
  const response = JSON.stringify({ results: [
    { isin: 'IE00B4L5Y983', name: 'Example Fund Class A', currency: 'EUR', shareClass: 'A', income: 'Accumulating' },
    { isin: 'IE00B3RBWM25', name: 'Example Fund Class B', currency: 'USD', shareClass: 'Class B', income: 'Distributing' },
    { isin: 'IE00B4L5Y984', name: 'Invalid ISIN' },
  ] });

  it('ranks matching class/currency first but returns alternatives for confirmation', () => {
    const candidates = parseFundFactsResults(response, 'Example Fund "A" (EUR) ACC');
    expect(candidates.map((candidate) => candidate.isin)).toEqual(['IE00B4L5Y983', 'IE00B3RBWM25']);
    expect(candidates[0]?.reasons).toContain('Share class A matches');
    expect(candidates[1]?.reasons).toContain('Currency differs: USD');
    expect(candidates[1]?.reasons).toContain('Share class differs: Class B');
    expect(candidates[1]?.reasons).toContain('Distribution policy differs: Distributing');
  });

  it('rejects unexpected provider response shapes', () => {
    expect(() => parseFundFactsResults('not json', 'fund')).toThrow('invalid JSON');
    expect(() => parseFundFactsResults('{"items":[]}', 'fund')).toThrow('unexpected response');
  });

  it('sends only the encoded search text with brokered secret authorization', async () => {
    const request = vi.fn().mockResolvedValue({ status: 200, body: response, headers: {} });
    const candidates = await searchFundFacts({ request }, ' Example & Fund ');
    expect(candidates).toHaveLength(2);
    expect(request).toHaveBeenCalledWith({
      url: 'https://fundfactsapi.com/api/v1/search?q=Example+%26+Fund&limit=20',
      method: 'GET',
      auth: { type: 'bearer', secretKey: FUNDFACTS_SECRET },
      timeoutSecs: 15,
    });
  });

  it('surfaces provider and empty-query failures', async () => {
    const request = vi.fn().mockResolvedValue({ status: 429, body: '', headers: {} });
    await expect(searchFundFacts({ request }, 'Fund')).rejects.toThrow('HTTP 429');
    await expect(searchFundFacts({ request }, ' ')).rejects.toThrow('Enter a fund name');
    expect(request).toHaveBeenCalledTimes(1);
  });
});
