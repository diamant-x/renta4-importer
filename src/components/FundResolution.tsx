import type { AddonContext, SymbolSearchResult } from '@wealthfolio/addon-sdk';
import { Alert, AlertDescription, AlertTitle, Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@wealthfolio/ui';
import { useEffect, useState } from 'react';
import {
  decisionLabel,
  isValidIsin,
  normalizeIsin,
  sharedDecisionNames,
} from '../fund-resolution';
import type { FundDecision, FundDecisions } from '../fund-resolution';
import { FUNDFACTS_SECRET, searchFundFacts } from '../fund-search';
import type { FundCandidate } from '../fund-search';
import type { FundIdentity } from '../parser/types';

interface FundResolutionProps {
  ctx: AddonContext;
  identities: FundIdentity[];
  initialSymbols: Record<string, string>;
  decisions: FundDecisions;
  onDecision: (name: string, decision?: FundDecision) => void;
  onBack: () => void;
  onContinue: () => void;
}

interface SearchState {
  query: string;
  candidates?: FundCandidate[];
  assets?: SymbolSearchResult[];
  message?: string;
}

export function FundResolution({
  ctx, identities, initialSymbols, decisions, onDecision, onBack, onContinue,
}: FundResolutionProps) {
  const [rows, setRows] = useState<Record<string, SearchState>>(() =>
    Object.fromEntries(identities.map((identity) => [
      identity.key,
      { query: identity.fundIsin ?? identity.fundName },
    ])),
  );
  const [manual, setManual] = useState<Record<string, string>>({});
  const [apiKey, setApiKey] = useState('');
  const [keySaved, setKeySaved] = useState(false);
  const [keyMessage, setKeyMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    ctx.api.secrets.get(FUNDFACTS_SECRET)
      .then((key) => { if (active) setKeySaved(!!key); })
      .catch(() => { if (active) setKeyMessage('Unable to access the secure key store.'); });
    return () => { active = false; };
  }, [ctx]);

  const updateRow = (key: string, patch: Partial<SearchState>) => {
    setRows((current) => ({
      ...current,
      [key]: {
        ...(current[key] ?? {
          query:
            identities.find((identity) => identity.key === key)?.fundName ?? key,
        }),
        ...patch,
      },
    }));
  };

  const saveKey = async () => {
    if (!apiKey.trim()) {
      setKeyMessage('Enter a FundFacts API key.');
      return;
    }
    setBusy(true);
    setKeyMessage(null);
    try {
      await ctx.api.secrets.set(FUNDFACTS_SECRET, apiKey.trim());
      setApiKey('');
      setKeySaved(true);
      setKeyMessage('FundFacts key saved securely.');
    } catch {
      setKeyMessage('Unable to save the FundFacts key in the secure key store.');
    } finally {
      setBusy(false);
    }
  };

  const removeKey = async () => {
    setBusy(true);
    setKeyMessage(null);
    try {
      await ctx.api.secrets.delete(FUNDFACTS_SECRET);
      setKeySaved(false);
      setKeyMessage('FundFacts key removed.');
    } catch {
      setKeyMessage('Unable to remove the FundFacts key.');
    } finally {
      setBusy(false);
    }
  };

  const lookup = async (key: string) => {
    if (!keySaved) {
      updateRow(key, { message: 'Save a FundFacts API key before searching.' });
      return;
    }
    updateRow(key, { message: 'Searching FundFacts…', candidates: undefined });
    try {
      const identity = identities.find((candidate) => candidate.key === key);
      const candidates = await searchFundFacts(
        ctx.api.network,
        rows[key]?.query ?? identity?.fundIsin ?? identity?.fundName ?? '',
      );
      updateRow(key, {
        candidates,
        message: candidates.length
          ? 'Review the share class and confirm a candidate.'
          : 'No results. Try a shorter name or enter an ISIN or custom symbol.',
      });
    } catch (error) {
      updateRow(key, {
        message: error instanceof Error && error.message.startsWith('FundFacts')
          ? error.message
          : 'FundFacts search failed. Check connectivity and try again.',
      });
    }
  };

  const runLookup = async (keysToSearch: string[]) => {
    setBusy(true);
    try {
      for (const key of keysToSearch) await lookup(key);
    } finally {
      setBusy(false);
    }
  };

  const searchAssets = async (key: string) => {
    const query = rows[key]?.query.trim();
    if (!query) {
      updateRow(key, { message: 'Enter a search term.' });
      return;
    }
    setBusy(true);
    updateRow(key, { message: 'Searching Wealthfolio…', assets: undefined });
    try {
      const results = await ctx.api.market.searchTicker(query);
      const assets = results.filter((result) => result.isExisting && result.existingAssetId);
      updateRow(key, {
        assets,
        message: assets.length ? 'Select an existing asset.' : 'No existing assets found.',
      });
    } catch {
      updateRow(key, { message: 'Wealthfolio asset search failed. Try again.' });
    } finally {
      setBusy(false);
    }
  };

  const useIsin = (key: string, input: string) => {
    if (!isValidIsin(input)) {
      updateRow(key, { message: 'Enter a valid 12-character ISIN with a valid check digit.' });
      return;
    }
    onDecision(key, { kind: 'isin', isin: normalizeIsin(input) });
    updateRow(key, { message: 'ISIN selected. Verify it identifies the exact share class.' });
  };

  return (
    <>
      <Alert className="mb-4">
        <AlertTitle>Fund search and privacy</AlertTitle>
        <AlertDescription>
          Searching FundFacts sends the search text, which may reveal your holdings, to FundFacts.
          Searching Wealthfolio may also contact its configured market-data provider.
          Searches run only when you choose them. No workbook or transaction rows are sent.
          Morningstar is not used because permission for its unofficial endpoint is unconfirmed.
        </AlertDescription>
      </Alert>
      <Card className="mb-4">
        <CardHeader>
          <CardTitle>FundFacts lookup</CardTitle>
          <CardDescription>
            Optional API key for FundFacts name search. Its search covers only funds already loaded
            in its database, so no result does not mean a fund does not exist.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="r4-fund-controls">
            <label>
              <span>FundFacts API key</span>
              <input type="password" autoComplete="off" value={apiKey} disabled={busy}
                onChange={(event) => setApiKey(event.currentTarget.value)} />
            </label>
            <Button variant="secondary" onClick={saveKey} disabled={busy}>Save key</Button>
            {keySaved && <Button variant="secondary" onClick={removeKey} disabled={busy}>Remove key</Button>}
            <Button variant="secondary" onClick={() => runLookup(identities.map((identity) => identity.key))} disabled={busy || !keySaved || identities.length === 0}>
              Search all funds
            </Button>
          </div>
          <p className="r4-hint" role="status">{keyMessage ?? (keySaved ? 'A key is saved in the system keyring.' : 'A key is not configured.')}</p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Identify funds</CardTitle>
          <CardDescription>
            Confirm the exact share class, currency and distribution policy. An ISIN check digit
            does not verify the fund. Unresolved fund activities cannot be imported.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {identities.length === 0 && <p>No fund operations were found. You can continue to review cash activities.</p>}
          {identities.map((identity) => {
            const { key, fundName: name } = identity;
            const row = rows[key] ?? {
              query: identity.fundIsin ?? name,
            };
            const input =
              manual[key] ??
              identity.fundIsin ??
              initialSymbols[key] ??
              '';
            const sharedNames = sharedDecisionNames(key, decisions).map(
              (sharedKey) =>
                identities.find((candidate) => candidate.key === sharedKey)
                  ?.fundName ?? sharedKey,
            );
            return (
              <section className="r4-fund" key={key}>
                <h3>{name}</h3>
                <p className="r4-hint">
                  {identity.fundManager && <>Manager: <strong>{identity.fundManager}</strong> · </>}
                  Currency: <strong>{identity.fundCurrency || 'not reported'}</strong> · Source: <strong>{identity.sourceFormat}</strong>
                </p>
                <p className="r4-hint">
                  Broker ISIN:{' '}
                  <strong>{identity.fundIsin ?? 'not reported'}</strong>
                  {identity.fundIsin && isValidIsin(identity.fundIsin)
                    ? ' · Suggested and check-digit validated'
                    : identity.fundIsin
                      ? ' · Invalid check digit'
                      : ''}
                </p>
                <p className="r4-hint">Selected: <strong>{decisionLabel(decisions[key])}</strong></p>
                {sharedNames.length > 0 && (
                  <p className="r4-hint" role="status">
                    This identity is also selected for {sharedNames.join(', ')}. Confirm these are the same share class.
                  </p>
                )}
                <div className="r4-fund-controls">
                  <label>
                    <span>Search text</span>
                    <input aria-label={`Search text for ${name}`} value={row.query} disabled={busy}
                        onChange={(event) => updateRow(key, { query: event.currentTarget.value, candidates: undefined, assets: undefined, message: undefined })} />
                  </label>
                    <Button variant="secondary" onClick={() => runLookup([key])} disabled={busy || !keySaved}>Search FundFacts</Button>
                    <Button variant="secondary" onClick={() => searchAssets(key)} disabled={busy}>Find existing asset</Button>
                </div>
                {row.message && <p className="r4-hint" role="status">{row.message}</p>}
                {row.candidates && row.candidates.length > 0 && (
                  <ul className="r4-candidates">
                    {row.candidates.map((candidate) => (
                      <li key={`${candidate.isin}-${candidate.name}`}>
                        <div>
                          <strong>{candidate.name}</strong> · {candidate.isin}
                          <small>{[candidate.issuer, candidate.shareClass, candidate.currency, candidate.income].filter(Boolean).join(' · ') || 'Share-class details unavailable'}</small>
                          <small>{candidate.reasons.join(' · ')}</small>
                        </div>
                        <Button variant="secondary" disabled={busy} onClick={() => useIsin(key, candidate.isin)}>Select ISIN</Button>
                      </li>
                    ))}
                  </ul>
                )}
                {row.assets && row.assets.length > 0 && (
                  <ul className="r4-candidates">
                    {row.assets.map((asset) => (
                      <li key={asset.existingAssetId}>
                        <span>{asset.longName || asset.shortName} · {asset.symbol} · {asset.currency || 'currency unknown'}</span>
                        <Button variant="secondary" disabled={busy} onClick={() => {
                          if (asset.existingAssetId) {
                            onDecision(key, { kind: 'asset', assetId: asset.existingAssetId, symbol: asset.symbol });
                            updateRow(key, { message: 'Existing asset selected. Confirm it is the correct share class.' });
                          }
                        }}>Select asset</Button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="r4-fund-controls">
                  <label>
                    <span>Manual ISIN or custom symbol</span>
                    <input aria-label={`ISIN or custom symbol for ${name}`} value={input} disabled={busy}
                      onChange={(event) => setManual((current) => ({ ...current, [key]: event.currentTarget.value }))} />
                  </label>
                  <Button variant="secondary" disabled={busy} onClick={() => useIsin(key, input)}>Use ISIN</Button>
                  <Button variant="secondary" disabled={busy} onClick={() => {
                    if (!input.trim()) {
                      updateRow(key, { message: 'Enter a non-empty custom symbol.' });
                      return;
                    }
                    onDecision(key, { kind: 'symbol', symbol: input.trim() });
                    updateRow(key, { message: 'Custom manual-price symbol selected.' });
                  }}>Use custom symbol</Button>
                  {decisions[key] && <Button variant="secondary" disabled={busy} onClick={() => onDecision(key)}>Clear</Button>}
                </div>
              </section>
            );
          })}
          <div className="r4-actions">
            <Button variant="secondary" disabled={busy} onClick={onBack}>Back to upload</Button>
            <Button disabled={busy} onClick={onContinue}>Review activities</Button>
          </div>
        </CardContent>
      </Card>
    </>
  );
}
