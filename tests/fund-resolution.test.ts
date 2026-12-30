import { describe, expect, it, vi } from 'vitest';
import {
  applyFundDecision,
  decisionIsValid,
  existingFundDecisionForIsin,
  storedAssetDecisionForIsin,
  fundNames,
  groupHasResolvedFunds,
  isValidIsin,
  sharedDecisionNames,
} from '../src/fund-resolution';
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
    expect(decisionIsValid({ kind: 'isin', isin: '  ' })).toBe(false);
    expect(decisionIsValid({
      kind: 'asset',
      assetId: ' ',
      symbol: 'EX',
      isin: 'IE00B4L5Y983',
    })).toBe(false);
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
      [destination.symbolName!]: {
        kind: 'asset' as const,
        assetId: 'opaque-asset-id',
        symbol: 'EX',
        isin: 'IE00B4L5Y983',
      },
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

  it('applies a corrected ISIN as a manual asset while retaining fund identity metadata', () => {
    const decisions = {
      [source.symbolName!]: { kind: 'isin' as const, isin: ' lu0225737302 ' },
    };
    const activity = {
      ...source,
      currency: 'USD',
      quoteCcy: 'USD',
      fundIdentity: {
        key: source.symbolName!,
        fundName: source.symbolName!,
        fundIsin: 'LU0225737302',
        fundCurrency: 'USD',
        sourceFormat: 'INTEGRATED_FUND_STATEMENT' as const,
      },
    };
    expect(applyFundDecision(activity, decisions)).toMatchObject({
      symbol: 'LU0225737302',
      currency: 'USD',
      quoteCcy: 'USD',
      quoteMode: 'MANUAL',
      instrumentType: 'EQUITY',
      metadata: {
        resolvedFund: {
          name: source.symbolName,
          isin: 'LU0225737302',
          currency: 'USD',
        },
      },
    });
  });

  it('warns when distinct broker labels were assigned the same identity', () => {
    const decisions = {
      first: { kind: 'isin' as const, isin: 'IE00B4L5Y983' },
      second: { kind: 'isin' as const, isin: 'ie00b4l5y983' },
      third: {
        kind: 'asset' as const,
        assetId: 'other',
        symbol: 'x',
        isin: 'IE00B4L5Y983',
      },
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
        isin: 'LU0225737302',
      },
    });
    expect(existing).toMatchObject({
      symbol: '',
      assetId: 'existing-usd-asset',
    });
    expect(existing.quoteMode).toBeUndefined();
  });

  it('finds a stored asset without activities through an offline import check', async () => {
    const checkImport = vi.fn(async (rows: any[]) =>
      rows.map((row) => ({ ...row, assetId: 'stored-asset' })));
    await expect(
      storedAssetDecisionForIsin(checkImport, 'BE0946564383', 'EUR', 'account'),
    ).resolves.toMatchObject({ kind: 'asset', assetId: 'stored-asset' });
    // These fields keep Wealthfolio from resolving the symbol online.
    expect(checkImport.mock.calls[0]![0][0]).toMatchObject({
      instrumentType: 'EQUITY',
      quoteMode: 'MANUAL',
      quoteCcy: 'EUR',
    });
    await expect(
      storedAssetDecisionForIsin(async (rows) => rows, 'BE0946564383', 'EUR', 'account'),
    ).resolves.toBeUndefined();
  });

  it('reuses only a unique exact existing Wealthfolio asset for an ISIN', () => {
    const activity = { assetId: 'wealthfolio-asset', assetSymbol: 'IE00B4L5Y983' };
    expect(existingFundDecisionForIsin(
      [activity, activity, { assetId: 'other', assetSymbol: 'FUND-EUR' }],
      ' ie00b4l5y983 ',
    )).toEqual({
      kind: 'asset',
      assetId: 'wealthfolio-asset',
      symbol: 'IE00B4L5Y983',
      isin: 'IE00B4L5Y983',
    });
    expect(existingFundDecisionForIsin(
      [{ assetId: 'other', assetSymbol: 'FUND-EUR' }],
      'IE00B4L5Y983',
    )).toBeUndefined();
    expect(existingFundDecisionForIsin(
      [activity, { ...activity, assetId: 'second-asset' }],
      'IE00B4L5Y983',
    )).toBeUndefined();
  });
});
