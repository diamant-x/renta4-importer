import type { Account, AddonContext } from '@wealthfolio/addon-sdk';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@wealthfolio/ui';
import { useEffect, useRef, useState } from 'react';
import {
  decisionIsValid,
  decisionLabel,
  existingFundDecisionForIsin,
  isValidIsin,
  normalizeIsin,
  sharedDecisionNames,
} from '../fund-resolution';
import type { FundDecision, FundDecisions } from '../fund-resolution';
import type { FundIdentity } from '../parser/types';

interface FundResolutionProps {
  ctx: AddonContext;
  identities: FundIdentity[];
  accounts: Account[];
  accountId: string;
  decisions: FundDecisions;
  onAccountChange: (accountId: string) => void;
  onDecision: (name: string, decision?: FundDecision) => void;
  onBack: () => void;
  onContinue: () => void;
}

interface IsinRow {
  isin: string;
  checking: boolean;
  message?: string;
}

export function FundResolution({
  ctx,
  identities,
  accounts,
  accountId,
  decisions,
  onAccountChange,
  onDecision,
  onBack,
  onContinue,
}: FundResolutionProps) {
  const [rows, setRows] = useState<Record<string, IsinRow>>(() =>
    Object.fromEntries(
      identities.map((identity) => [
        identity.key,
        { isin: identity.fundIsin ? normalizeIsin(identity.fundIsin) : '', checking: false },
      ]),
    ),
  );
  const lookupVersions = useRef<Record<string, number>>({});
  const lookupTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const lookupExisting = async (identity: FundIdentity, isinValue: string) => {
    const isin = normalizeIsin(isinValue);
    if (!isValidIsin(isin)) {
      onDecision(identity.key, undefined);
      setRows((current) => ({
        ...current,
        [identity.key]: {
          isin: isinValue,
          checking: false,
          message: isinValue.trim()
            ? 'Enter a valid 12-character ISIN with a valid check digit.'
            : 'ISIN is required.',
        },
      }));
      return;
    }

    const version = (lookupVersions.current[identity.key] ?? 0) + 1;
    lookupVersions.current[identity.key] = version;
    onDecision(identity.key, { kind: 'isin', isin });
    setRows((current) => ({
      ...current,
      [identity.key]: { isin, checking: true, message: 'Checking for an existing asset…' },
    }));

    try {
      const results = await ctx.api.market.searchTicker(isin);
      if (
        lookupVersions.current[identity.key] !== version
      ) return;
      const existing = existingFundDecisionForIsin(results, isin);
      if (existing) {
        onDecision(identity.key, existing);
        setRows((current) => ({
          ...current,
          [identity.key]: {
            isin,
            checking: false,
            message: 'Existing Wealthfolio asset reused.',
          },
        }));
      } else {
        onDecision(identity.key, { kind: 'isin', isin });
        setRows((current) => ({
          ...current,
          [identity.key]: {
            isin,
            checking: false,
            message: 'No exact existing asset found; a manual ISIN asset will be used.',
          },
        }));
      }
    } catch {
      if (
        lookupVersions.current[identity.key] !== version
      ) return;
      onDecision(identity.key, { kind: 'isin', isin });
      setRows((current) => ({
        ...current,
        [identity.key]: {
          isin,
          checking: false,
          message: 'Lookup unavailable; a manual ISIN asset will be used.',
        },
      }));
    }
  };

  useEffect(() => {
    for (const identity of identities) {
      void lookupExisting(identity, identity.fundIsin ?? '');
    }
    return () => {
      for (const identity of identities) {
        lookupVersions.current[identity.key] =
          (lookupVersions.current[identity.key] ?? 0) + 1;
      }
      for (const timer of Object.values(lookupTimers.current)) {
        clearTimeout(timer);
      }
      lookupTimers.current = {};
    };
    // Initial lookup should run once per identity set.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx, identities]);

  const handleIsinChange = (identity: FundIdentity, isinValue: string) => {
    lookupVersions.current[identity.key] =
      (lookupVersions.current[identity.key] ?? 0) + 1;
    clearTimeout(lookupTimers.current[identity.key]);
    setRows((current) => ({
      ...current,
      [identity.key]: {
        isin: isinValue,
        checking: false,
        message: isValidIsin(isinValue)
          ? 'ISIN corrected; checking existing assets…'
          : isinValue.trim()
            ? 'Enter a valid 12-character ISIN with a valid check digit.'
            : 'ISIN is required.',
      },
    }));
    if (!isValidIsin(isinValue)) {
      onDecision(identity.key, undefined);
      return;
    }
    onDecision(identity.key, undefined);
    setRows((current) => ({
      ...current,
      [identity.key]: {
        isin: isinValue,
        checking: true,
        message: 'ISIN corrected; checking existing assets…',
      },
    }));
    lookupTimers.current[identity.key] = setTimeout(() => {
      void lookupExisting(identity, isinValue);
    }, 300);
  };

  const unresolvedCount = identities.filter(
    (identity) => !decisionIsValid(decisions[identity.key]),
  ).length;
  const existingCount = identities.filter(
    (identity) => decisions[identity.key]?.kind === 'asset',
  ).length;
  const checking = identities.some(
    (identity) => rows[identity.key]?.checking,
  );
  const busy = checking;
  const selectedAccount = accounts.find((account) => account.id === accountId);

  return (
    <div className="r4-mapping">
      <div className="r4-mapping-toolbar">
        <div>
          <strong>{identities.length} unique funds</strong>
          <span>
            {existingCount} existing assets reused
            {unresolvedCount > 0 && ` · ${unresolvedCount} need a valid ISIN`}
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
          <Button variant="secondary" onClick={onBack} disabled={busy}>
            Back
          </Button>
          <Button
            onClick={onContinue}
            disabled={busy || !accountId || unresolvedCount > 0}
          >
            Continue
          </Button>
        </div>
      </div>

      {unresolvedCount > 0 && (
        <Alert className="mb-4">
          <AlertTitle>Correct fund ISINs</AlertTitle>
          <AlertDescription>
            Missing or malformed ISINs can be corrected here. Every fund activity
            must have a valid ISIN before it can be selected for import.
          </AlertDescription>
        </Alert>
      )}

      <Table containerClassName="r4-mapping-table-wrap" className="r4-mapping-table">
        <TableHeader>
          <TableRow>
            <TableHead>ISIN</TableHead>
            <TableHead>Fund</TableHead>
            <TableHead>CCY</TableHead>
            <TableHead>Wealthfolio asset</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {identities.map((identity) => {
            const row = rows[identity.key] ?? {
              isin: identity.fundIsin ?? '',
              checking: false,
            };
            const decision = decisions[identity.key];
            const sharedNames = sharedDecisionNames(identity.key, decisions).map(
              (sharedKey) =>
                identities.find((candidate) => candidate.key === sharedKey)
                  ?.fundName ?? sharedKey,
            );
            return (
              <TableRow key={identity.key}>
                <TableCell className="r4-mapping-isin">
                  <input
                    aria-label={`ISIN for ${identity.fundName}`}
                    className="r4-mapping-search-input"
                    value={row.isin}
                    onChange={(event) =>
                      handleIsinChange(identity, event.currentTarget.value)
                    }
                    spellCheck={false}
                  />
                  {row.isin && !isValidIsin(row.isin) && (
                    <small>Invalid ISIN</small>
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
                <TableCell className="r4-mapping-status">
                  {row.checking ? (
                    <span className="r4-status-muted">Checking…</span>
                  ) : decisionIsValid(decision) ? (
                    <span className="r4-status-mapped">
                      {decisionLabel(decision)}
                      {decision?.kind === 'asset'
                        ? ' · Existing asset reused'
                        : ' · Manual ISIN asset'}
                    </span>
                  ) : (
                    <span className="r4-status-warning">Needs a valid ISIN</span>
                  )}
                  {row.message && <small>{row.message}</small>}
                  {sharedNames.length > 0 && (
                    <small>
                      Same resolution is used for {sharedNames.join(', ')}.
                    </small>
                  )}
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
        Wealthfolio is queried only for an exact existing asset with the final
        ISIN. Provider-only suggestions are not used. Destination account:{' '}
        {selectedAccount?.name ?? 'not selected'}.
      </p>
    </div>
  );
}
