import type {
  Account,
  ActivityImport,
  AddonContext,
} from '@wealthfolio/addon-sdk';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Icons,
  Page,
  PageContent,
  PageHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@wealthfolio/ui';
import { useEffect, useMemo, useState } from 'react';
import type { DragEvent } from 'react';
import { buildInfo } from '../build-info';
import { canRecordInEur, recordFundsInEur } from '../parser/eur-restatement';
import { mapToActivities } from '../parser/mapper';
import { parseRenta4WorkbookSet } from '../parser/workbooks';
import type {
  MappingResult,
  ParsedWorkbooks,
  ReviewGroup,
} from '../parser/types';
import type { FundIdentity } from '../parser/types';
import {
  applyFundDecision,
  decisionLabel,
  fundActivityKey,
  groupHasResolvedFunds,
} from '../fund-resolution';
import type { FundDecision, FundDecisions } from '../fund-resolution';
import {
  isValidIsin,
  uniqueFundIdentities,
} from '../fund-identity';
import {
  mergeValidatedActivity,
  selectValidatedActivities,
} from '../import-selection';
import { FundResolution } from './FundResolution';
import styles from './importer.css?inline';

interface ImporterPageProps {
  ctx: AddonContext;
}

type Stage = 'idle' | 'funds' | 'review' | 'importing' | 'done';

function isExcelFile(file: File): boolean {
  return /\.(xls|xlsx)$/i.test(file.name);
}

function formatAmount(amount?: number): string {
  return amount === undefined
    ? '—'
    : new Intl.NumberFormat(undefined, {
        style: 'currency',
        currency: 'EUR',
      }).format(amount);
}

function formatRange(range?: { from: string; to: string }): string {
  return range ? `${range.from} → ${range.to}` : 'Not available';
}

function DiagnosticsPanel({ mapping }: { mapping?: MappingResult }) {
  const buildRows = [
    ['Version', buildInfo.version],
    ['Source revision', buildInfo.sourceRevision],
    ['Built', buildInfo.buildTimestamp],
    ['Build ID', buildInfo.buildId],
  ];
  const parserRows = mapping
    ? [
        [
          'Operations source',
          mapping.diagnostics.parser.operationsSourceFormat ?? 'Unknown',
        ],
        ['Operations', mapping.diagnostics.parser.operations],
        [
          'Operations period',
          formatRange(mapping.diagnostics.parser.operationsDateRange),
        ],
        [
          'Statement period',
          formatRange(mapping.diagnostics.parser.statementDateRange),
        ],
        [
          'Period compatibility',
          mapping.diagnostics.parser.periodCompatibility ?? 'UNKNOWN',
        ],
        ['Transfer out', mapping.diagnostics.parser.transferOut],
        ['Transfer in', mapping.diagnostics.parser.transferIn],
        ['Cash buys', mapping.diagnostics.parser.cashBuys],
        ['Cash sells', mapping.diagnostics.parser.cashSells],
        ['Cash movements', mapping.diagnostics.parser.cashMovements],
        ['Statement transfers', mapping.diagnostics.parser.statementTransfers],
        ['Workbooks merged', mapping.diagnostics.parser.mergedFiles ?? 2],
        ['Overlapping rows skipped', mapping.diagnostics.parser.duplicateRowsSkipped ?? 0],
        [
          'Managers',
          mapping.diagnostics.parser.detectedManagers?.join(', ') || '—',
        ],
        [
          'Fund identities',
          mapping.diagnostics.parser.fundIdentityCount ?? 0,
        ],
        ['ISINs', mapping.diagnostics.parser.isinCount ?? 0],
        ['Valid ISINs', mapping.diagnostics.parser.validIsinCount ?? 0],
        ['Missing ISINs', mapping.diagnostics.parser.missingIsinCount ?? 0],
        ['Invalid ISINs', mapping.diagnostics.parser.invalidIsinCount ?? 0],
        ['Valuations ignored', mapping.diagnostics.parser.valuationsIgnored ?? 0],
        [
          'Native currencies',
          mapping.diagnostics.parser.nativeCurrencies?.join(', ') || '—',
        ],
        [
          'Non-EUR operations',
          mapping.diagnostics.parser.nonEurOperations ?? 0,
        ],
        ['Parser issues', mapping.diagnostics.parser.issues],
      ]
    : [];
  const mapperRows = mapping
    ? [
        ['Conversion matches', mapping.diagnostics.mapper.conversionMatches],
        ['Conversion activities', mapping.diagnostics.mapper.conversionActivities],
        [
          'Unmatched transfer operations',
          mapping.diagnostics.mapper.unmatchedTransferOperations,
        ],
        ['Matched cash trades', mapping.diagnostics.mapper.matchedCashTrades],
        ['Unmatched cash trades', mapping.diagnostics.mapper.unmatchedCashTrades],
        [
          'Unmatched fund cash movements',
          mapping.diagnostics.mapper.unmatchedCashMovements,
        ],
        [
          'Exact-alias cash matches',
          mapping.diagnostics.mapper.exactAliasCashMatches ?? 0,
        ],
        [
          'Constrained-fuzzy cash matches',
          mapping.diagnostics.mapper.fuzzyAliasCashMatches ?? 0,
        ],
        [
          'Ambiguous cash candidates',
          mapping.diagnostics.mapper.ambiguousCashMatches ?? 0,
        ],
        [
          'Boundary transfer reviews',
          mapping.diagnostics.mapper.boundaryTransferReviews ?? 0,
        ],
        [
          'ISIN-backed operations',
          mapping.diagnostics.mapper.isinBackedOperations ?? 0,
        ],
        [
          'Missing-ISIN operations',
          mapping.diagnostics.mapper.missingIsinOperations ?? 0,
        ],
        [
          'Cross-currency candidates',
          mapping.diagnostics.mapper.crossCurrencyConversionCandidates ?? 0,
        ],
        [
          'Blocked cross-currency conversions',
          mapping.diagnostics.mapper.blockedCrossCurrencyConversions ?? 0,
        ],
        ['Ready groups', mapping.diagnostics.mapper.readyGroups],
        ['Draft groups', mapping.diagnostics.mapper.draftGroups],
        ['Review groups', mapping.diagnostics.mapper.reviewGroups],
        ['Activities', mapping.diagnostics.mapper.activities],
      ]
    : [];

  return (
    <details className="r4-diagnostics">
      <summary>Build and import diagnostics</summary>
      <div className="r4-diagnostics-grid">
        <section>
          <h3>Running addon</h3>
          <dl>
            {buildRows.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd><code>{value}</code></dd>
              </div>
            ))}
          </dl>
        </section>
        {mapping && (
          <>
            <section>
              <h3>Parser</h3>
              <dl>
                {parserRows.map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            </section>
            <section>
              <h3>Mapper</h3>
              <dl>
                {mapperRows.map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            </section>
          </>
        )}
      </div>
      {mapping && (
        <section>
          <h3>Cash reconciliation diagnostics</h3>
          <p className="r4-hint">
            Raw names, normalized aliases, and candidate constraints are shown locally.
            Copy this table to diagnose an unmatched movement without sharing the workbook.
          </p>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Operation</TableHead>
                <TableHead>Operation data</TableHead>
                <TableHead>Match</TableHead>
                <TableHead>Top cash candidates</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(mapping.diagnostics.mapper.cashMatchDiagnostics ?? []).map((row) => (
                <TableRow key={row.operationKey}>
                  <TableCell>
                    <strong>{row.operationName}</strong>
                    <br />
                    <code>{row.operationAlias}</code>
                  </TableCell>
                  <TableCell>
                    {row.operationDate} · row {row.operationRowNumber}<br />
                    {row.operationKind} · {row.operationAmount} EUR
                    <br />
                    {row.operationCurrency} · currencyConfirmed={String(row.currencyConfirmed)}
                  </TableCell>
                  <TableCell>
                    {row.matchedMovementKey
                      ? `${row.matchingMethod} · ${row.matchingScore?.toFixed(3)} · ${row.matchedMovementKey}`
                      : 'No match'}
                  </TableCell>
                  <TableCell>
                    {row.candidates.slice(0, 5).map((candidate) => (
                      <div key={candidate.movementKey}>
                        <strong>{candidate.movementName}</strong>
                        {' '}· row {candidate.movementRowNumber}
                        {' '}· {candidate.movementDate}
                        {' '}· amount {candidate.movementAmount}
                        {' '}· sign={String(candidate.signMatches)}
                        {' '}· eur={String(candidate.amountMatches)}
                        {' '}· date={String(candidate.dateMatches)}
                        {' '}· exact={String(candidate.nameExact)}
                        {' '}· score={candidate.nameScore.toFixed(3)}
                        {' '}· distance={candidate.dateDistanceDays}
                        {' '}· constrained={String(candidate.constrained)}
                      </div>
                    ))}
                    {row.candidates.length === 0 && 'No cash purchase/sale movements'}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      )}
    </details>
  );
}

function PartialPeriodWarning({ mapping }: { mapping: MappingResult }) {
  if (mapping.diagnostics.parser.periodCompatibility !== 'PARTIAL_OVERLAP') {
    return null;
  }
  return (
    <Alert className="mb-4">
      <Icons.AlertCircle className="h-4 w-4" />
      <AlertTitle>Partially overlapping report periods</AlertTitle>
      <AlertDescription>
        Operations cover {formatRange(mapping.diagnostics.parser.operationsDateRange)}
        {' '}but the statement covers {formatRange(mapping.diagnostics.parser.statementDateRange)}.
        {' '}Boundary transfer legs may be missing. Review every edge row and Wealthfolio
        duplicate check before import; occurrence-based source IDs can shift in a
        re-export that starts mid-series.
      </AlertDescription>
    </Alert>
  );
}

export function ImporterPage({ ctx }: ImporterPageProps) {
  const [stage, setStage] = useState<Stage>('idle');
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [accountId, setAccountId] = useState('');
  const [operationsFiles, setOperationsFiles] = useState<File[]>([]);
  const [statementFiles, setStatementFiles] = useState<File[]>([]);
  const [mapping, setMapping] = useState<MappingResult | null>(null);
  const [parsedWorkbooks, setParsedWorkbooks] = useState<ParsedWorkbooks | null>(null);
  const [eurFunds, setEurFunds] = useState<Set<string>>(new Set());
  const [funds, setFunds] = useState<FundIdentity[]>([]);
  const [fundDecisions, setFundDecisions] = useState<FundDecisions>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [validated, setValidated] = useState<ActivityImport[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resultMessage, setResultMessage] = useState<string | null>(null);
  const [dragging, setDragging] = useState<'operations' | 'statement' | null>(null);
  const [importCounts, setImportCounts] = useState({
    total: 0,
    imported: 0,
    skipped: 0,
    duplicates: 0,
    assetsCreated: 0,
  });

  useEffect(() => {
    let active = true;
    ctx.api.accounts
      .getAll()
      .then((availableAccounts) => {
        if (!active) return;
        const eligible = availableAccounts.filter((account) => account.isActive);
        setAccounts(eligible);
        const defaultAccount = eligible.find((account) => account.isDefault);
        if (defaultAccount) setAccountId(defaultAccount.id);
        else if (eligible.length > 0) setAccountId(eligible[0].id);
      })
      .catch(() => {
        if (active) setError('Unable to load Wealthfolio accounts.');
      });
    return () => {
      active = false;
    };
  }, [ctx]);

  const selectedGroups = useMemo(
    () => mapping?.groups.filter((group) =>
      group.importable && selected.has(group.id) && groupHasResolvedFunds(group, fundDecisions),
    ) ?? [],
    [mapping, selected, fundDecisions],
  );
  const selectedActivityCount = selectedGroups.reduce(
    (count, group) => count + group.activities.length,
    0,
  );
  const duplicateCount =
    validated?.filter((row) => row.duplicateOfId || row.duplicateOfLineNumber != null).length ?? 0;
  const invalidCount =
    validated?.filter((row) => !row.isValid && !row.duplicateOfId && row.duplicateOfLineNumber == null).length ?? 0;

  const updateFundDecision = (fundKey: string, decision?: FundDecision) => {
    setFundDecisions((current) => {
      const next = { ...current };
      if (decision) next[fundKey] = decision;
      else delete next[fundKey];
      return next;
    });
    setValidated(null);
    setResultMessage(null);
  };

  const handleFiles = (which: 'operations' | 'statement', fileList: File[]) => {
    if (fileList.some((file) => !isExcelFile(file))) {
      setError('Choose Excel workbooks with an .xls or .xlsx extension.');
      return;
    }
    const files = [...fileList].sort((left, right) => left.name.localeCompare(right.name));
    if (which === 'operations') setOperationsFiles(files);
    else setStatementFiles(files);
    setError(null);
    setMapping(null);
    setParsedWorkbooks(null);
    setEurFunds(new Set());
    setFunds([]);
    setFundDecisions({});
    setValidated(null);
    setSelected(new Set());
    setResultMessage(null);
  };

  const handleDrop = (
    which: 'operations' | 'statement',
    event: DragEvent<HTMLLabelElement>,
  ) => {
    event.preventDefault();
    setDragging(null);
    handleFiles(which, Array.from(event.dataTransfer.files ?? []));
  };

  const applyMapping = (next: MappingResult) => {
    setMapping(next);
    setSelected(
      new Set(
        next.groups.filter((group) => group.importable && !group.isDraft).map((group) => group.id),
      ),
    );
    setValidated(null);
  };

  const toggleEurFund = (fundKey: string, checked: boolean) => {
    if (!parsedWorkbooks) return;
    const next = new Set(eurFunds);
    if (checked) next.add(fundKey);
    else next.delete(fundKey);
    setEurFunds(next);
    applyMapping(mapToActivities(recordFundsInEur(parsedWorkbooks, next)));
    setResultMessage(null);
  };

  const parseFiles = async () => {
    if (operationsFiles.length === 0 || statementFiles.length === 0) {
      setError('Select at least one operations and one statement workbook to continue.');
      return;
    }
    if (mapping) {
      setError(null);
      setStage('funds');
      return;
    }
    setBusy(true);
    setError(null);
    setResultMessage(null);
    try {
      const parsed = parseRenta4WorkbookSet(
        await Promise.all(operationsFiles.map((file) => file.arrayBuffer())),
        await Promise.all(statementFiles.map((file) => file.arrayBuffer())),
      );
      setParsedWorkbooks(parsed);
      applyMapping(mapToActivities(parsed));
      const identities = uniqueFundIdentities(parsed.operations);
      setFunds(identities);
      setFundDecisions(
        Object.fromEntries(
          identities
            .filter(
              (identity) =>
                identity.fundIsin && isValidIsin(identity.fundIsin),
            )
            .map((identity) => [
              identity.key,
              { kind: 'isin' as const, isin: identity.fundIsin! },
            ]),
        ),
      );
      setStage('funds');
    } catch (parseError) {
      setError(
        parseError instanceof Error
          ? parseError.message
          : 'Unable to parse the workbooks.',
      );
    } finally {
      setBusy(false);
    }
  };

  const validateSelected = async () => {
    if (!accountId) {
      setError('Choose the Wealthfolio account for these activities.');
      return;
    }
    if (selectedActivityCount === 0) {
      setError('Select at least one importable activity group.');
      return;
    }
    setBusy(true);
    setError(null);
    setResultMessage(null);
    try {
      const activities = selectedGroups.flatMap((group) =>
        group.activities.map(
          (activity) =>
            ({
              ...applyFundDecision(activity, fundDecisions),
              accountId,
              sourceGroupId: activity.sourceGroupId
                ? `${accountId}:${activity.sourceGroupId}`
                : undefined,
            }) satisfies ActivityImport,
        ),
      );
      const response = await ctx.api.activities.checkImport(activities);
      if (response.length !== activities.length ||
        response.some((row) => !activities.some((original) =>
          original.sourceRecordId === row.sourceRecordId &&
          original.sourceGroupId === row.sourceGroupId
        ))) {
        throw new Error('Unexpected validation response.');
      }
      setValidated(response.map((row) => {
        const original = activities.find(
          (activity) =>
            activity.sourceRecordId === row.sourceRecordId &&
            activity.sourceGroupId === row.sourceGroupId,
        );
        return mergeValidatedActivity(original, row);
      }));
    } catch {
      setError('Wealthfolio could not validate the selected activities.');
      setValidated(null);
    } finally {
      setBusy(false);
    }
  };

  const importSelected = async () => {
    if (!validated || !accountId) {
      setError('Check the selected activities before importing.');
      return;
    }
    const importable = selectValidatedActivities(validated);
    if (importable.length === 0) {
      setError('There are no valid, non-duplicate activities to import.');
      return;
    }
    setBusy(true);
    setStage('importing');
    setError(null);
    setResultMessage(null);
    try {
      const result = await ctx.api.activities.import(importable);
      if (!result.summary.success) {
        setError('Wealthfolio reported that the import was not fully successful. Check the activity list before retrying.');
        setStage('review');
      } else {
        setImportCounts({
          total: result.summary.total,
          imported: result.summary.imported,
          skipped: result.summary.skipped,
          duplicates: result.summary.duplicates,
          assetsCreated: result.summary.assetsCreated,
        });
        setResultMessage(
          `Imported ${result.summary.imported}; skipped ${result.summary.skipped}; duplicates ${result.summary.duplicates}.`,
        );
        setValidated(null);
        setStage('done');
      }
    } catch {
      setError('Wealthfolio could not import these activities.');
      setStage('review');
    } finally {
      setBusy(false);
    }
  };

  const toggleGroup = (group: ReviewGroup, checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(group.id);
      else next.delete(group.id);
      return next;
    });
    setValidated(null);
    setResultMessage(null);
  };

  const selectAllImportable = () => {
    setSelected(
      new Set(
        mapping?.groups
          .filter((group) => group.importable && !group.isDraft && groupHasResolvedFunds(group, fundDecisions))
          .map((group) => group.id) ?? [],
      ),
    );
    setValidated(null);
  };

  const reset = () => {
    setStage('idle');
    setOperationsFiles([]);
    setStatementFiles([]);
    setMapping(null);
    setParsedWorkbooks(null);
    setEurFunds(new Set());
    setFunds([]);
    setFundDecisions({});
    setSelected(new Set());
    setValidated(null);
    setError(null);
    setResultMessage(null);
  };

  return (
    <Page className="r4-page">
      <style>{styles}</style>
      {stage === 'idle' && (
        <>
          <PageHeader
            heading="Renta 4 Importer"
            text="Bring your Renta 4 fund activity into Wealthfolio"
            dragRegion={false}
          />
          <PageContent>
            <div className="r4-centered">
              {error && (
                <Alert variant="error" className="mb-4">
                  <Icons.AlertCircle className="h-4 w-4" />
                  <AlertTitle>Unable to continue</AlertTitle>
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}

              <Card className="mb-4">
                <CardHeader>
                  <CardTitle>Select both workbooks</CardTitle>
                  <CardDescription>
                    Choose the operations and portfolio statement exports from Renta 4.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="r4-upload-grid">
                    <label
                      className={`r4-file ${dragging === 'operations' ? 'r4-file-dragging' : ''}`}
                      onDragEnter={(event) => {
                        event.preventDefault();
                        setDragging('operations');
                      }}
                      onDragOver={(event) => event.preventDefault()}
                      onDragLeave={() => setDragging(null)}
                      onDrop={(event) => handleDrop('operations', event)}
                    >
                      <Icons.UploadSimple className="h-10 w-10 text-muted-foreground mb-2" />
                      <strong>Operations workbook(s)</strong>
                      <span>
                        Listado de Operaciones de Fondos de Inversión
                        <br />
                        or Extractos de Fondos Integrados
                      </span>
                      <small>A same-period statement workbook is still required.</small>
                      <input
                        type="file"
                        accept=".xls,.xlsx"
                        multiple
                        disabled={busy}
                        onChange={(event) =>
                          handleFiles('operations', Array.from(event.currentTarget.files ?? []))
                        }
                      />
                      <small>
                        {operationsFiles.length > 0
                          ? operationsFiles.map((file) => file.name).join(', ')
                          : 'Drop or choose .xls / .xlsx (several years allowed)'}
                      </small>
                    </label>
                    <label
                      className={`r4-file ${dragging === 'statement' ? 'r4-file-dragging' : ''}`}
                      onDragEnter={(event) => {
                        event.preventDefault();
                        setDragging('statement');
                      }}
                      onDragOver={(event) => event.preventDefault()}
                      onDragLeave={() => setDragging(null)}
                      onDrop={(event) => handleDrop('statement', event)}
                    >
                      <Icons.UploadSimple className="h-10 w-10 text-muted-foreground mb-2" />
                      <strong>Statement workbook(s)</strong>
                      <span>Same-period Extracto de Patrimonio<br />Select every year to pair switches across year ends</span>
                      <input
                        type="file"
                        accept=".xls,.xlsx"
                        multiple
                        disabled={busy}
                        onChange={(event) =>
                          handleFiles('statement', Array.from(event.currentTarget.files ?? []))
                        }
                      />
                      <small>
                        {statementFiles.length > 0
                          ? statementFiles.map((file) => file.name).join(', ')
                          : 'Drop or choose .xls / .xlsx (several years allowed)'}
                      </small>
                    </label>
                  </div>
                  <Button
                    onClick={parseFiles}
                    disabled={busy || operationsFiles.length === 0 || statementFiles.length === 0}
                  >
                    {busy ? 'Working…' : 'Continue'}
                  </Button>
                </CardContent>
              </Card>

              <Card className="mb-4">
                <CardHeader>
                  <CardTitle>How it works</CardTitle>
                </CardHeader>
                <CardContent>
                  <ol className="r4-steps">
                    {[
                      ['Upload', 'Select both Renta 4 workbook exports.'],
                      ['Map funds', 'Correct fund ISINs and reuse exact existing Wealthfolio assets.'],
                      ['Review', 'Check activities and choose the destination account.'],
                      ['Validate', 'Wealthfolio checks symbols, duplicates, and conversions.'],
                      ['Import', 'Approved activities are created in Wealthfolio.'],
                    ].map(([title, text], index) => (
                      <li key={title}>
                        <span>{index + 1}</span>
                        <div>
                          <strong>{title}</strong>
                          <p>{text}</p>
                        </div>
                      </li>
                    ))}
                  </ol>
                </CardContent>
              </Card>

              <Alert>
                <Icons.Info className="h-4 w-4" />
                <AlertTitle>Privacy</AlertTitle>
                <AlertDescription>
                  Workbooks are parsed locally. Fund mapping sends only the final
                  ISIN to Wealthfolio for exact existing-asset lookup.
                </AlertDescription>
              </Alert>
              <DiagnosticsPanel />
            </div>
          </PageContent>
        </>
      )}

      {stage === 'funds' && mapping && (
        <>
          <PageHeader heading="Map funds" text="Match Renta 4 fund ISINs to Wealthfolio assets" dragRegion={false} />
          <PageContent>
            {mapping.diagnostics.parser.periodCompatibility === 'DISJOINT' && (
              <Alert variant="error" className="mb-4">
                <Icons.AlertCircle className="h-4 w-4" />
                <AlertTitle>Report periods do not overlap</AlertTitle>
                <AlertDescription>
                  Choose an Extracto de Patrimonio covering the operations period.
                  No activities from this pair can be imported.
                </AlertDescription>
              </Alert>
            )}
            <PartialPeriodWarning mapping={mapping} />
            <DiagnosticsPanel mapping={mapping} />
            {funds.some(canRecordInEur) && (
              <Card className="mb-4">
                <CardHeader>
                  <CardTitle>Record foreign-currency funds in EUR</CardTitle>
                  <CardDescription>
                    Wealthfolio cannot convert between currencies. Selecting a fund records its
                    purchases, sales and switches with the EUR amounts reported by Renta 4, so
                    currency gains are no longer shown separately. If Wealthfolio already holds
                    the fund in its original currency, this import may be rejected or mismatched.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  {funds.filter(canRecordInEur).map((fund) => (
                    <label key={fund.key} className="block">
                      <input
                        type="checkbox"
                        checked={eurFunds.has(fund.key)}
                        onChange={(event) =>
                          toggleEurFund(fund.key, event.currentTarget.checked)
                        }
                      />{' '}
                      Record {fund.fundName} ({fund.fundIsin ?? 'no ISIN'}, {fund.fundCurrency}) in EUR
                    </label>
                  ))}
                </CardContent>
              </Card>
            )}
            <FundResolution
              ctx={ctx}
              identities={funds}
              accounts={accounts}
              accountId={accountId}
              decisions={fundDecisions}
              onAccountChange={(nextAccountId) => {
                setAccountId(nextAccountId);
                setValidated(null);
              }}
              onDecision={updateFundDecision}
              onBack={() => setStage('idle')}
              onContinue={() => { setError(null); setStage('review'); }}
            />
          </PageContent>
        </>
      )}

      {(stage === 'review' || stage === 'importing') && mapping && (
        <>
          <PageHeader
            heading={stage === 'importing' ? 'Importing activities' : 'Review activities'}
            text={`${mapping.groups.length} rows found · ${selectedGroups.length} groups selected · ${selectedActivityCount} activities`}
            dragRegion={false}
          />
          <PageContent>
            {error && (
              <Alert variant="error" className="mb-4">
                <Icons.AlertCircle className="h-4 w-4" />
                <AlertTitle>Unable to continue</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <DiagnosticsPanel mapping={mapping} />
            <PartialPeriodWarning mapping={mapping} />
            {mapping.diagnostics.parser.periodCompatibility === 'DISJOINT' && (
              <Alert variant="error" className="mb-4">
                <Icons.AlertCircle className="h-4 w-4" />
                <AlertTitle>Activity mapping blocked</AlertTitle>
                <AlertDescription>
                  The operations and statement date ranges are disjoint. Replace
                  one of the workbooks with a same-period export before importing.
                </AlertDescription>
              </Alert>
            )}
            <Card aria-labelledby="review-heading">
              <CardHeader>
                <div className="r4-section-heading">
                  <div>
                    <CardTitle id="review-heading">Review activities</CardTitle>
                    <CardDescription>
                      Confirm the destination account and selected activities.
                    </CardDescription>
                  </div>
                  <div className="r4-fund-controls">
                    <Button variant="secondary" onClick={() => { setValidated(null); setStage('funds'); }} disabled={busy}>
                      Map funds
                    </Button>
                    <Button variant="secondary" onClick={selectAllImportable} disabled={busy}>
                      Select ready
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent>

          <label className="r4-account">
            <span>Destination account</span>
            <select
              value={accountId}
              disabled={busy}
              onChange={(event) => {
                setAccountId(event.currentTarget.value);
                setValidated(null);
              }}
            >
              <option value="">Choose an account</option>
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name} · {account.currency}
                </option>
              ))}
            </select>
          </label>

          <Table containerClassName="r4-table-wrap" className="r4-table">
              <TableHeader>
                <TableRow>
                  <TableHead>Include</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Activity</TableHead>
                  <TableHead>Fund / asset symbol</TableHead>
                  <TableHead>Units</TableHead>
                  <TableHead>Unit price</TableHead>
                  <TableHead>Amount</TableHead>
                  <TableHead>Review</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {mapping.groups.map((group) => {
                  const fundsResolved = groupHasResolvedFunds(group, fundDecisions);
                  const validationRows =
                    validated?.filter((row) =>
                      group.activities.some(
                        (activity) =>
                          activity.sourceRecordId === row.sourceRecordId,
                      ),
                    ) ?? [];
                  const duplicate = validationRows.some(
                    (row) => row.duplicateOfId || row.duplicateOfLineNumber != null,
                  );
                  const invalid = validationRows.some(
                    (row) => !row.isValid && !row.duplicateOfId && row.duplicateOfLineNumber == null,
                  );
                  return (
                    <TableRow
                      key={group.id}
                      className={
                        !group.importable
                          ? 'r4-row-blocked'
                          : group.isDraft
                            ? 'r4-row-draft'
                            : ''
                      }
                    >
                      <TableCell>
                        <input
                          aria-label={`Include ${group.category} ${group.summary}`}
                          type="checkbox"
                          checked={selected.has(group.id) && fundsResolved}
                          disabled={!group.importable || !fundsResolved || busy}
                          onChange={(event) =>
                            toggleGroup(group, event.currentTarget.checked)
                          }
                        />
                      </TableCell>
                      <TableCell>{group.date || '—'}</TableCell>
                      <TableCell>
                        <strong>{group.category}</strong>
                        <small className="r4-summary">{group.summary}</small>
                      </TableCell>
                      <TableCell>
                        {group.activities.length === 0 ? (
                          '—'
                        ) : (
                          <div className="r4-symbols">
                            {group.activities.map((activity, index) => (
                              <label
                                className="r4-symbol-field"
                                key={`${activity.sourceRecordId ?? group.id}-${index}`}
                              >
                                <span>
                                  {activity.symbolName ?? activity.activityType}
                                </span>
                                {activity.symbolName
                                  ? decisionLabel(
                                      fundDecisions[
                                        fundActivityKey(activity) ?? ''
                                      ],
                                    )
                                  : '—'}
                              </label>
                            ))}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        {group.activities
                          .map((activity) =>
                            activity.quantity === undefined
                              ? ''
                              : String(activity.quantity),
                          )
                          .filter(Boolean)
                          .join(' / ') || '—'}
                      </TableCell>
                      <TableCell>
                        {group.activities
                          .map((activity) =>
                            activity.unitPrice === undefined
                              ? ''
                              : String(activity.unitPrice),
                          )
                          .filter(Boolean)
                          .join(' / ') || '—'}
                      </TableCell>
                      <TableCell>{formatAmount(group.amount)}</TableCell>
                      <TableCell>
                        {!group.importable ? (
                          <Badge variant="secondary">Review only</Badge>
                        ) : !fundsResolved ? (
                          <Badge variant="warning-subtle">Identify fund</Badge>
                        ) : duplicate ? (
                          <Badge variant="warning-subtle">Duplicate</Badge>
                        ) : invalid ? (
                          <Badge variant="destructive-subtle">Invalid</Badge>
                        ) : group.isDraft ? (
                          <Badge variant="warning-subtle">Draft</Badge>
                        ) : (
                          <Badge variant="success-subtle">Ready</Badge>
                        )}
                        {group.reviewReason && <small className="r4-summary">{group.reviewReason}</small>}
                        {group.reviewDetails?.map((detail) => (
                          <small className="r4-summary" key={detail}>{detail}</small>
                        ))}
                        {invalid && validationRows.flatMap((row) =>
                          Object.values(row.errors ?? {}).flat(),
                        ).map((message, index) => <small key={index} className="r4-summary">{message}</small>)}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>

          <p className="r4-hint">
            Cross-currency transfers require review and cannot be imported as
            Wealthfolio conversions. Unmatched complete cash fund operations can be imported as DRAFT
            activities for correction. Unmatched transfer operations and
            statement-only fund movements remain review-only. Fund conversions
            are posted on the arrival date with the original execution dates
            retained as metadata. Identify every fund in a group before selecting it.
          </p>
          {validated && (
            <p className="r4-hint" role="status">
              Validation: {duplicateCount} duplicates · {invalidCount} invalid
              activities. Duplicates, invalid rows, and incomplete conversion pairs will not be imported.
            </p>
          )}
          <div className="r4-actions">
            <Button
              variant="secondary"
              onClick={validateSelected}
              disabled={busy || selectedActivityCount === 0}
            >
              Check selected
            </Button>
            <Button
              onClick={importSelected}
              disabled={
                busy ||
                !validated ||
                selectValidatedActivities(validated).length === 0
              }
            >
              {stage === 'importing' ? 'Importing…' : 'Import selected'}
            </Button>
          </div>
              </CardContent>
            </Card>
          </PageContent>
        </>
      )}

      {stage === 'done' && (
        <>
          <PageHeader heading="Import complete" dragRegion={false} />
          <PageContent>
            <div className="r4-centered r4-done">
              <Card>
                <CardHeader>
                  <CardTitle>Import summary</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="r4-stat-grid">
                    <div><span>Total</span><strong>{importCounts.total}</strong></div>
                    <div><span>Imported</span><strong className="r4-stat-success">{importCounts.imported}</strong></div>
                    <div><span>Skipped</span><strong>{importCounts.skipped}</strong></div>
                    <div><span>Duplicates</span><strong>{importCounts.duplicates}</strong></div>
                    <div><span>Assets created</span><strong>{importCounts.assetsCreated}</strong></div>
                  </div>
                  {resultMessage && (
                    <Alert variant="success" role="status" className="mb-4">
                      <Icons.CheckCircle className="h-4 w-4" />
                      <AlertDescription>{resultMessage}</AlertDescription>
                    </Alert>
                  )}
                  <Button variant="secondary" className="w-full" onClick={reset}>
                    Import another file
                  </Button>
                </CardContent>
              </Card>
            </div>
          </PageContent>
        </>
      )}
    </Page>
  );
}
