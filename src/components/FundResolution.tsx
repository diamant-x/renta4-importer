import type {
  Account,
  AddonContext,
  ImportMappingData,
  SymbolSearchResult,
} from '@wealthfolio/addon-sdk';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@wealthfolio/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  decisionIsValid,
  decisionLabel,
  fundDecisionForSearchResult,
  fundSearchCandidates,
  isValidIsin,
  mergeFundSymbolMappings,
  normalizeIsin,
  savedFundDecisionForSearchResults,
  sharedDecisionNames,
  uniqueCurrencyFundSearchResult,
} from '../fund-resolution';
import type { FundDecision, FundDecisions } from '../fund-resolution';
import type { FundIdentity } from '../parser/types';

interface FundResolutionProps {
  ctx: AddonContext;
  identities: FundIdentity[];
  accounts: Account[];
  accountId: string;
  initialSymbols: Record<string, string>;
  decisions: FundDecisions;
  onAccountChange: (accountId: string) => void;
  onDecision: (name: string, decision?: FundDecision) => void;
  onBack: () => void;
  onContinue: () => void;
}

interface SearchState {
  query: string;
  results?: SymbolSearchResult[];
  suggestion?: SymbolSearchResult;
  searching?: boolean;
  message?: string;
  open?: boolean;
}

const emptyMapping = (accountId: string): ImportMappingData => ({
  accountId,
  fieldMappings: {},
  activityMappings: {},
  symbolMappings: {},
  accountMappings: {},
});

function sourceFallback(
  identity: FundIdentity,
  initialSymbols: Record<string, string>,
): FundDecision | undefined {
  if (identity.fundIsin && isValidIsin(identity.fundIsin)) {
    return { kind: 'isin', isin: normalizeIsin(identity.fundIsin) };
  }
  const symbol = initialSymbols[identity.key]?.trim();
  return symbol ? { kind: 'symbol', symbol } : undefined;
}

function resultName(result: SymbolSearchResult): string {
  return result.longName || result.shortName || result.symbol;
}

export function FundResolution({
  ctx,
  identities,
  accounts,
  accountId,
  initialSymbols,
  decisions,
  onAccountChange,
  onDecision,
  onBack,
  onContinue,
}: FundResolutionProps) {
  const [rows, setRows] = useState<Record<string, SearchState>>(() =>
    Object.fromEntries(identities.map((identity) => [
      identity.key,
      {
        query:
          identity.fundIsin ??
          initialSymbols[identity.key] ??
          identity.fundName,
      },
    ])),
  );
  const [mapping, setMapping] = useState<ImportMappingData | null>(null);
  const [loadingMappings, setLoadingMappings] = useState(false);
  const [mappingWarning, setMappingWarning] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [persistFailed, setPersistFailed] = useState(false);
  const debounceTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const searchVersions = useRef<Record<string, number>>({});
  const accountGeneration = useRef(0);

  const updateRow = (key: string, patch: Partial<SearchState>) => {
    setRows((current) => ({
      ...current,
      [key]: {
        ...(current[key] ?? {
          query:
            identities.find((identity) => identity.key === key)?.fundName ??
            key,
        }),
        ...patch,
      },
    }));
  };

  const selectResult = (key: string, result: SymbolSearchResult) => {
    searchVersions.current[key] = (searchVersions.current[key] ?? 0) + 1;
    onDecision(key, fundDecisionForSearchResult(result));
    updateRow(key, {
      suggestion: undefined,
      message: 'Wealthfolio asset selected.',
      open: false,
    });
  };

  const resetToSource = (identity: FundIdentity) => {
    searchVersions.current[identity.key] =
      (searchVersions.current[identity.key] ?? 0) + 1;
    onDecision(identity.key, sourceFallback(identity, initialSymbols));
    updateRow(identity.key, {
      query:
        identity.fundIsin ??
        initialSymbols[identity.key] ??
        identity.fundName,
      results: undefined,
      suggestion: undefined,
      message: undefined,
      searching: false,
      open: false,
    });
  };

  const searchAssets = async (
    identity: FundIdentity,
    query: string,
    automatic: boolean,
  ) => {
    const trimmed = query.trim();
    if (!trimmed) {
      updateRow(identity.key, { message: 'Enter an ISIN or fund name.' });
      return;
    }

    const version = (searchVersions.current[identity.key] ?? 0) + 1;
    searchVersions.current[identity.key] = version;
    const generation = accountGeneration.current;
    updateRow(identity.key, {
      searching: true,
      results: undefined,
      suggestion: undefined,
      message: automatic
        ? 'Searching Wealthfolio by ISIN…'
        : 'Searching Wealthfolio…',
    });
    try {
      const results = fundSearchCandidates(
        await ctx.api.market.searchTicker(trimmed),
        identity.fundIsin ?? '',
        identity.fundCurrency,
      );
      if (
        searchVersions.current[identity.key] !== version ||
        accountGeneration.current !== generation
      ) return;
      const unique = automatic
        ? uniqueCurrencyFundSearchResult(
            results,
            identity.fundIsin ?? '',
            identity.fundCurrency,
          )
        : undefined;
      if (unique) {
        onDecision(identity.key, fundDecisionForSearchResult(unique));
        updateRow(identity.key, {
          searching: false,
          results,
          message: 'A unique same-currency match was selected.',
        });
        return;
      }
      updateRow(identity.key, {
        searching: false,
        results,
        suggestion: automatic ? results[0] : undefined,
        message:
          results.length === 0
            ? identity.fundIsin && isValidIsin(identity.fundIsin)
              ? 'No market-data match. The source ISIN will be used as a custom asset.'
              : 'No Wealthfolio match. Search another name or use a custom symbol.'
            : automatic
              ? 'Review the suggested Wealthfolio asset.'
              : 'Select a Wealthfolio asset.',
      });
    } catch {
      if (
        searchVersions.current[identity.key] !== version ||
        accountGeneration.current !== generation
      ) return;
      updateRow(identity.key, {
        searching: false,
        message:
          identity.fundIsin && isValidIsin(identity.fundIsin)
            ? 'Wealthfolio search is unavailable. The source ISIN remains selected as a custom asset.'
            : 'Wealthfolio search failed. Try again or use a custom symbol.',
      });
    }
  };

  useEffect(() => {
    let active = true;
    accountGeneration.current += 1;
    const generation = accountGeneration.current;
    for (const identity of identities) {
      searchVersions.current[identity.key] =
        (searchVersions.current[identity.key] ?? 0) + 1;
    }
    for (const timer of Object.values(debounceTimers.current)) {
      clearTimeout(timer);
    }
    debounceTimers.current = {};
    if (!accountId) {
      setMapping(emptyMapping(''));
      setMappingWarning('Choose an account before loading saved mappings.');
      return () => {
        active = false;
      };
    }

    setLoadingMappings(true);
    setMappingWarning(null);
    setPersistFailed(false);
    ctx.api.activities
      .getImportMapping(accountId)
      .catch(() => {
        if (active) {
          setMappingWarning(
            'Saved mappings could not be loaded. Current selections remain usable.',
          );
          setPersistFailed(true);
        }
        return emptyMapping(accountId);
      })
      .then(async (saved) => {
        if (!active) return;
        setMapping(saved);
        await Promise.all(
          identities.map(async (identity) => {
            if (!active || accountGeneration.current !== generation) return;
            if (!identity.fundIsin || !isValidIsin(identity.fundIsin)) return;
            const isin = normalizeIsin(identity.fundIsin);
            const mappedSymbol = saved.symbolMappings?.[isin]?.trim();
            if (mappedSymbol && mappedSymbol !== isin) {
              onDecision(identity.key, {
                kind: 'market',
                symbol: mappedSymbol,
              });
              try {
                const results = await ctx.api.market.searchTicker(mappedSymbol);
                if (!active || accountGeneration.current !== generation) return;
                const restored = savedFundDecisionForSearchResults(
                  results,
                  mappedSymbol,
                  identity.fundCurrency,
                );
                if (restored) onDecision(identity.key, restored);
              } catch {
                // The generic saved symbol remains usable if provider lookup fails.
              }
              return;
            }
            onDecision(identity.key, {
              kind: 'isin',
              isin,
            });
            await searchAssets(identity, isin, true);
          }),
        );
      })
      .finally(() => {
        if (active) setLoadingMappings(false);
      });

    return () => {
      active = false;
      accountGeneration.current += 1;
      for (const identity of identities) {
        searchVersions.current[identity.key] =
          (searchVersions.current[identity.key] ?? 0) + 1;
      }
      for (const timer of Object.values(debounceTimers.current)) {
        clearTimeout(timer);
      }
      debounceTimers.current = {};
    };
    // The screen is mounted for one parsed file; account changes intentionally reload it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx, accountId]);

  useEffect(() => () => {
    for (const timer of Object.values(debounceTimers.current)) {
      clearTimeout(timer);
    }
  }, []);

  const handleQueryChange = (identity: FundIdentity, query: string) => {
    searchVersions.current[identity.key] =
      (searchVersions.current[identity.key] ?? 0) + 1;
    updateRow(identity.key, {
      query,
      results: undefined,
      suggestion: undefined,
      message: undefined,
    });
    onDecision(identity.key, sourceFallback(identity, initialSymbols));
    clearTimeout(debounceTimers.current[identity.key]);
    if (query.trim()) {
      debounceTimers.current[identity.key] = setTimeout(() => {
        void searchAssets(identity, query, false);
      }, 400);
    }
  };

  const handleOpenChange = (identity: FundIdentity, open: boolean) => {
    updateRow(identity.key, { open });
    if (open && !rows[identity.key]?.results && !rows[identity.key]?.searching) {
      void searchAssets(
        identity,
        rows[identity.key]?.query ??
          identity.fundIsin ??
          identity.fundName,
        false,
      );
    }
  };

  const useCustomSymbol = (identity: FundIdentity, symbol: string) => {
    const trimmed = symbol.trim();
    if (!trimmed) {
      updateRow(identity.key, { message: 'Enter a non-empty custom symbol.' });
      return;
    }
    searchVersions.current[identity.key] =
      (searchVersions.current[identity.key] ?? 0) + 1;
    onDecision(identity.key, { kind: 'symbol', symbol: trimmed });
    updateRow(identity.key, {
      open: false,
      suggestion: undefined,
      message: 'Custom manual-price symbol selected.',
    });
  };

  const acceptAll = () => {
    for (const identity of identities) {
      const suggestion = rows[identity.key]?.suggestion;
      if (suggestion) selectResult(identity.key, suggestion);
    }
  };

  const mappedCount = identities.filter((identity) => {
    const kind = decisions[identity.key]?.kind;
    return kind === 'market' || kind === 'asset';
  }).length;
  const suggestionCount = identities.filter(
    (identity) => rows[identity.key]?.suggestion,
  ).length;
  const searching = identities.some(
    (identity) => rows[identity.key]?.searching,
  );
  const unresolvedCount = identities.filter(
    (identity) => !decisionIsValid(decisions[identity.key]),
  ).length;
  const busy = loadingMappings || saving || searching;
  const selectedAccount = useMemo(
    () => accounts.find((account) => account.id === accountId),
    [accounts, accountId],
  );

  const saveAndContinue = async () => {
    if (persistFailed) {
      onContinue();
      return;
    }
    if (!accountId) {
      setMappingWarning('Choose the destination Wealthfolio account.');
      return;
    }
    setSaving(true);
    try {
      const current = mapping ?? emptyMapping(accountId);
      const saved = await ctx.api.activities.saveImportMapping({
        ...current,
        accountId,
        symbolMappings: mergeFundSymbolMappings(
          current.symbolMappings ?? {},
          identities,
          decisions,
        ),
      });
      setMapping(saved);
      setMappingWarning(null);
    } catch {
      setMappingWarning(
        'Mappings could not be saved. Current selections will still be used for this import.',
      );
      setPersistFailed(true);
      return;
    } finally {
      setSaving(false);
    }
    onContinue();
  };

  return (
    <div className="r4-mapping">
      <div className="r4-mapping-toolbar">
        <div>
          <strong>{identities.length} unique funds</strong>
          <span>
            {mappedCount} mapped
            {suggestionCount > 0 && ` · ${suggestionCount} suggested`}
            {unresolvedCount > 0 && ` · ${unresolvedCount} need a selection`}
          </span>
        </div>
        <div className="r4-mapping-actions">
          <label className="r4-account r4-mapping-account">
            <span>Import into</span>
            <select
              value={accountId}
              disabled={busy}
              onChange={(event) => onAccountChange(event.currentTarget.value)}
            >
              <option value="">Choose an account</option>
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name} · {account.currency}
                </option>
              ))}
            </select>
          </label>
          {suggestionCount > 0 && (
            <Button
              variant="secondary"
              onClick={acceptAll}
              disabled={busy}
            >
              Accept all ({suggestionCount})
            </Button>
          )}
          <Button variant="secondary" onClick={onBack} disabled={busy}>
            Back
          </Button>
          <Button
            onClick={() => void saveAndContinue()}
            disabled={busy || !accountId || unresolvedCount > 0}
          >
            {saving
              ? 'Saving…'
              : persistFailed
                ? 'Continue without saving'
                : 'Continue'}
          </Button>
        </div>
      </div>

      <p className="r4-hint r4-mapping-help">
        ISINs are searched through Wealthfolio's configured market-data provider.
        A unique same-currency match is selected automatically. Other results
        stay pending for confirmation; unmatched valid ISINs remain custom
        manual-price assets.
      </p>

      {mappingWarning && (
        <Alert className="mb-4">
          <AlertTitle>Mapping notice</AlertTitle>
          <AlertDescription>{mappingWarning}</AlertDescription>
        </Alert>
      )}

      <Table containerClassName="r4-mapping-table-wrap" className="r4-mapping-table">
        <TableHeader>
          <TableRow>
            <TableHead>ISIN</TableHead>
            <TableHead>Fund</TableHead>
            <TableHead>CCY</TableHead>
            <TableHead>Wealthfolio asset</TableHead>
            <TableHead>Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {identities.map((identity) => {
            const key = identity.key;
            const row = rows[key] ?? { query: identity.fundName };
            const decision = decisions[key];
            const mapped = decision?.kind === 'market' || decision?.kind === 'asset';
            const canSearch =
              !!identity.fundIsin && isValidIsin(identity.fundIsin);
            const canReset =
              mapped ||
              (decision?.kind === 'symbol' &&
                canSearch &&
                normalizeIsin(decision.symbol) !==
                  normalizeIsin(identity.fundIsin ?? ''));
            const sharedNames = sharedDecisionNames(key, decisions).map(
              (sharedKey) =>
                identities.find((candidate) => candidate.key === sharedKey)
                  ?.fundName ?? sharedKey,
            );
            return (
              <TableRow key={key}>
                <TableCell className="r4-mapping-isin">
                  {identity.fundIsin ?? '—'}
                  {identity.fundIsin && !isValidIsin(identity.fundIsin) && (
                    <small>Invalid check digit</small>
                  )}
                </TableCell>
                <TableCell className="r4-mapping-fund">
                  <strong>{identity.fundName}</strong>
                  <small>
                    {[identity.fundManager, identity.sourceFormat]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </TableCell>
                <TableCell>{identity.fundCurrency || '—'}</TableCell>
                <TableCell className="r4-mapping-search-cell">
                  <Popover
                    open={!!row.open}
                    onOpenChange={(open) => handleOpenChange(identity, open)}
                  >
                    <div className="r4-mapping-search-trigger-wrap">
                      <PopoverTrigger
                        type="button"
                        aria-label={`Search Wealthfolio for ${identity.fundName}`}
                        className="r4-mapping-search-trigger"
                      >
                        {mapped
                          ? decisionLabel(decision)
                          : row.query || 'Search Wealthfolio…'}
                      </PopoverTrigger>
                      {row.searching && <span className="r4-spinner" aria-label="Searching" />}
                    </div>
                    <PopoverContent
                      align="start"
                      collisionPadding={8}
                      className="r4-mapping-popover"
                    >
                      <input
                        autoFocus
                        aria-label={`Search text for ${identity.fundName}`}
                        className="r4-mapping-search-input"
                        value={row.query}
                        onChange={(event) =>
                          handleQueryChange(identity, event.currentTarget.value)
                        }
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault();
                            clearTimeout(debounceTimers.current[key]);
                            void searchAssets(identity, row.query, false);
                          }
                        }}
                        spellCheck={false}
                      />
                      {row.results && row.results.length > 0 && (
                        <div className="r4-mapping-results">
                          {row.results.map((result) => (
                            <button
                              key={`${result.existingAssetId ?? result.symbol}-${result.exchange}-${result.providerId ?? ''}`}
                              type="button"
                              onClick={() => selectResult(key, result)}
                            >
                              <span>
                                <strong>
                                  {result.canonicalSymbol ?? result.symbol}
                                </strong>
                                <small>{resultName(result)}</small>
                              </span>
                              <small>
                                {[
                                  result.exchangeName ?? result.exchange,
                                  result.currency,
                                  result.isExisting ? 'Existing' : result.providerId,
                                ].filter(Boolean).join(' · ')}
                              </small>
                            </button>
                          ))}
                        </div>
                      )}
                      {row.results && row.results.length === 0 && (
                        <p className="r4-mapping-empty">No results found.</p>
                      )}
                      {row.query.trim() && !canSearch && (
                        <Button
                          variant="secondary"
                          className="r4-mapping-custom"
                          onClick={() => useCustomSymbol(identity, row.query)}
                        >
                          Use as custom symbol
                        </Button>
                      )}
                      {row.query.trim() && canSearch &&
                        normalizeIsin(row.query) !== normalizeIsin(identity.fundIsin ?? '') && (
                          <Button
                            variant="secondary"
                            className="r4-mapping-custom"
                            onClick={() => useCustomSymbol(identity, row.query)}
                          >
                            Use as custom symbol
                          </Button>
                        )}
                    </PopoverContent>
                  </Popover>
                  {decision && canReset && (
                    <button
                      type="button"
                      className="r4-mapping-reset"
                      onClick={() => resetToSource(identity)}
                    >
                      Reset
                    </button>
                  )}
                </TableCell>
                <TableCell className="r4-mapping-status">
                  {mapped ? (
                    <span className="r4-status-mapped">
                      Mapped ✓ · {decisionLabel(decision)}
                    </span>
                  ) : row.suggestion ? (
                    <div className="r4-suggestion">
                      <span>
                        <strong>
                          {row.suggestion.canonicalSymbol ?? row.suggestion.symbol}
                        </strong>
                        <small>
                          {[
                            row.suggestion.exchangeName ?? row.suggestion.exchange,
                            row.suggestion.currency,
                          ].filter(Boolean).join(' · ')}
                        </small>
                      </span>
                      <button
                        type="button"
                        className="r4-suggestion-accept"
                        aria-label={`Accept ${row.suggestion.symbol} for ${identity.fundName}`}
                        title="Accept suggestion"
                        onClick={() => selectResult(key, row.suggestion!)}
                      >
                        ✓
                      </button>
                      <button
                        type="button"
                        className="r4-suggestion-reject"
                        aria-label={`Reject suggestion for ${identity.fundName}`}
                        title="Keep source-ISIN custom asset"
                        onClick={() =>
                          updateRow(key, {
                            suggestion: undefined,
                            message: 'Suggestion skipped; source selection retained.',
                          })
                        }
                      >
                        ✕
                      </button>
                    </div>
                  ) : row.searching ? (
                    <span className="r4-status-muted">Searching…</span>
                  ) : decisionIsValid(decision) ? (
                    <span className="r4-status-muted">
                      {decision?.kind === 'isin'
                        ? 'Custom asset · source ISIN'
                        : `Custom asset · ${decisionLabel(decision)}`}
                    </span>
                  ) : (
                    <span className="r4-status-warning">Needs a symbol</span>
                  )}
                  {sharedNames.length > 0 && (
                    <small>
                      Same selection is used for {sharedNames.join(', ')}.
                    </small>
                  )}
                  {row.message && <small>{row.message}</small>}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {identities.length === 0 && (
        <p className="r4-hint">
          No fund operations were found. Continue to review the cash activities.
        </p>
      )}
      <p className="r4-hint">
        Searching sends only the entered ISIN/fund text to Wealthfolio's
        configured market-data provider. Confirm share class and currency before
        accepting a match. Destination account: {selectedAccount?.name ?? 'not selected'}.
      </p>
    </div>
  );
}
