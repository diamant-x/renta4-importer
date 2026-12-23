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

interface FundResolutionProps {
  ctx: AddonContext;
  names: string[];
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
  ctx, names, initialSymbols, decisions, onDecision, onBack, onContinue,
}: FundResolutionProps) {
  const [rows, setRows] = useState<Record<string, SearchState>>(() =>
    Object.fromEntries(names.map((name) => [name, { query: name }])),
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

  const updateRow = (name: string, patch: Partial<SearchState>) => {
    setRows((current) => ({
      ...current,
      [name]: { ...(current[name] ?? { query: name }), ...patch },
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

  const lookup = async (name: string) => {
    if (!keySaved) {
      updateRow(name, { message: 'Save a FundFacts API key before searching.' });
      return;
    }
    updateRow(name, { message: 'Searching FundFacts…', candidates: undefined });
    try {
      const candidates = await searchFundFacts(ctx.api.network, rows[name]?.query ?? name);
      updateRow(name, {
        candidates,
        message: candidates.length
          ? 'Review the share class and confirm a candidate.'
          : 'No results. Try a shorter name or enter an ISIN or custom symbol.',
      });
    } catch (error) {
      updateRow(name, {
        message: error instanceof Error && error.message.startsWith('FundFacts')
          ? error.message
          : 'FundFacts search failed. Check connectivity and try again.',
      });
    }
  };

  const runLookup = async (namesToSearch: string[]) => {
    setBusy(true);
    try {
      for (const name of namesToSearch) await lookup(name);
    } finally {
      setBusy(false);
    }
  };

  const searchAssets = async (name: string) => {
    const query = rows[name]?.query.trim();
    if (!query) {
      updateRow(name, { message: 'Enter a search term.' });
      return;
    }
    setBusy(true);
    updateRow(name, { message: 'Searching Wealthfolio…', assets: undefined });
    try {
      const results = await ctx.api.market.searchTicker(query);
      const assets = results.filter((result) => result.isExisting && result.existingAssetId);
      updateRow(name, {
        assets,
        message: assets.length ? 'Select an existing asset.' : 'No existing assets found.',
      });
    } catch {
      updateRow(name, { message: 'Wealthfolio asset search failed. Try again.' });
    } finally {
      setBusy(false);
    }
  };

  const useIsin = (name: string, input: string) => {
    if (!isValidIsin(input)) {
      updateRow(name, { message: 'Enter a valid 12-character ISIN with a valid check digit.' });
      return;
    }
    onDecision(name, { kind: 'isin', isin: normalizeIsin(input) });
    updateRow(name, { message: 'ISIN selected. Verify it identifies the exact share class.' });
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
            <Button variant="secondary" onClick={() => runLookup(names)} disabled={busy || !keySaved || names.length === 0}>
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
          {names.length === 0 && <p>No fund operations were found. You can continue to review cash activities.</p>}
          {names.map((name) => {
            const row = rows[name] ?? { query: name };
            const input = manual[name] ?? initialSymbols[name] ?? '';
            const sharedNames = sharedDecisionNames(name, decisions);
            return (
              <section className="r4-fund" key={name}>
                <h3>{name}</h3>
                <p className="r4-hint">Selected: <strong>{decisionLabel(decisions[name])}</strong></p>
                {sharedNames.length > 0 && (
                  <p className="r4-hint" role="status">
                    This identity is also selected for {sharedNames.join(', ')}. Confirm these are the same share class.
                  </p>
                )}
                <div className="r4-fund-controls">
                  <label>
                    <span>Search text</span>
                    <input aria-label={`Search text for ${name}`} value={row.query} disabled={busy}
                      onChange={(event) => updateRow(name, { query: event.currentTarget.value, candidates: undefined, assets: undefined, message: undefined })} />
                  </label>
                  <Button variant="secondary" onClick={() => runLookup([name])} disabled={busy || !keySaved}>Search FundFacts</Button>
                  <Button variant="secondary" onClick={() => searchAssets(name)} disabled={busy}>Find existing asset</Button>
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
                        <Button variant="secondary" disabled={busy} onClick={() => useIsin(name, candidate.isin)}>Select ISIN</Button>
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
                            onDecision(name, { kind: 'asset', assetId: asset.existingAssetId, symbol: asset.symbol });
                            updateRow(name, { message: 'Existing asset selected. Confirm it is the correct share class.' });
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
                      onChange={(event) => setManual((current) => ({ ...current, [name]: event.currentTarget.value }))} />
                  </label>
                  <Button variant="secondary" disabled={busy} onClick={() => useIsin(name, input)}>Use ISIN</Button>
                  <Button variant="secondary" disabled={busy} onClick={() => {
                    if (!input.trim()) {
                      updateRow(name, { message: 'Enter a non-empty custom symbol.' });
                      return;
                    }
                    onDecision(name, { kind: 'symbol', symbol: input.trim() });
                    updateRow(name, { message: 'Custom manual-price symbol selected.' });
                  }}>Use custom symbol</Button>
                  {decisions[name] && <Button variant="secondary" disabled={busy} onClick={() => onDecision(name)}>Clear</Button>}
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
