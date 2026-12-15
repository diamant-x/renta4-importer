import type {
  Account,
  ActivityImport,
  AddonContext,
} from '@wealthfolio/addon-sdk';
import { useEffect, useMemo, useState } from 'react';
import { mapToActivities } from '../parser/mapper';
import { parseRenta4Workbooks } from '../parser/workbooks';
import type { MappingResult, ReviewGroup } from '../parser/types';
import { selectValidatedActivities } from '../import-selection';
import styles from './importer.css?inline';

interface ImporterPageProps {
  ctx: AddonContext;
}

type Stage = 'idle' | 'review' | 'importing' | 'done';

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

export function ImporterPage({ ctx }: ImporterPageProps) {
  const [stage, setStage] = useState<Stage>('idle');
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [accountId, setAccountId] = useState('');
  const [operationsFile, setOperationsFile] = useState<File | null>(null);
  const [statementFile, setStatementFile] = useState<File | null>(null);
  const [mapping, setMapping] = useState<MappingResult | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [validated, setValidated] = useState<ActivityImport[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resultMessage, setResultMessage] = useState<string | null>(null);
  const [importCounts, setImportCounts] = useState({
    total: 0,
    imported: 0,
    skipped: 0,
    duplicates: 0,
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
    () => mapping?.groups.filter((group) => selected.has(group.id)) ?? [],
    [mapping, selected],
  );
  const selectedActivityCount = selectedGroups.reduce(
    (count, group) => count + group.activities.length,
    0,
  );
  const duplicateCount =
    validated?.filter((row) => row.duplicateOfId || row.duplicateOfLineNumber != null).length ?? 0;
  const invalidCount =
    validated?.filter((row) => !row.isValid && !row.duplicateOfId && row.duplicateOfLineNumber == null).length ?? 0;

  const updateSymbol = (fundName: string, symbol: string) => {
    setMapping((current) =>
      current
        ? {
            groups: current.groups.map((group) => ({
              ...group,
              activities: group.activities.map((activity) =>
                activity.symbolName === fundName ? { ...activity, symbol } : activity,
              ),
            })),
          }
        : current,
    );
    setValidated(null);
    setResultMessage(null);
  };

  const handleFiles = (which: 'operations' | 'statement', file: File | null) => {
    if (file && !isExcelFile(file)) {
      setError('Choose an Excel workbook with an .xls or .xlsx extension.');
      return;
    }
    if (which === 'operations') setOperationsFile(file);
    else setStatementFile(file);
    setError(null);
    setMapping(null);
    setValidated(null);
    setSelected(new Set());
    setResultMessage(null);
  };

  const parseFiles = async () => {
    if (!operationsFile || !statementFile) {
      setError('Select both Renta 4 workbooks to continue.');
      return;
    }
    setBusy(true);
    setError(null);
    setResultMessage(null);
    try {
      const parsed = parseRenta4Workbooks(
        await operationsFile.arrayBuffer(),
        await statementFile.arrayBuffer(),
      );
      const next = mapToActivities(parsed);
      setMapping(next);
      setSelected(
        new Set(
          next.groups.filter((group) => group.importable && !group.isDraft).map((group) => group.id),
        ),
      );
      setValidated(null);
      setStage('review');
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
              ...activity,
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
      setValidated(response.map((row) => ({
        ...row,
        isDraft: row.isDraft || !!activities.find(
          (original) => original.sourceRecordId === row.sourceRecordId,
        )?.isDraft,
      })));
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
          .filter((group) => group.importable && !group.isDraft)
          .map((group) => group.id) ?? [],
      ),
    );
    setValidated(null);
  };

  const reset = () => {
    setStage('idle');
    setOperationsFile(null);
    setStatementFile(null);
    setMapping(null);
    setSelected(new Set());
    setValidated(null);
    setError(null);
    setResultMessage(null);
  };

  return (
    <main className="r4-page">
      <style>{styles}</style>
      {stage === 'idle' && (
        <div className="r4-centered">
      <header className="r4-header">
        <div>
          <p className="r4-eyebrow">Wealthfolio addon</p>
          <h1>Renta 4 Importer</h1>
          <p className="r4-lede">
            Bring your Renta 4 fund activity into Wealthfolio. Both workbooks
            are parsed locally and nothing is saved until you review it.
          </p>
        </div>
      </header>

      <section className="r4-card" aria-labelledby="upload-heading">
        <div className="r4-card-heading">
          <h2 id="upload-heading">Select both workbooks</h2>
          <p>Choose the operations and portfolio statement exports from Renta 4.</p>
        </div>
        <div className="r4-upload-grid">
          <label className="r4-file">
            <span className="r4-upload-icon" aria-hidden="true">↑</span>
            <strong>Operations workbook</strong>
            <span>Listado de Operaciones de Fondos de Inversión</span>
            <input
              type="file"
              accept=".xls,.xlsx"
              disabled={busy}
              onChange={(event) =>
                handleFiles('operations', event.currentTarget.files?.[0] ?? null)
              }
            />
            <small>{operationsFile?.name ?? 'Choose .xls or .xlsx'}</small>
          </label>
          <label className="r4-file">
            <span className="r4-upload-icon" aria-hidden="true">↑</span>
            <strong>Statement workbook</strong>
            <span>Extracto de Patrimonio</span>
            <input
              type="file"
              accept=".xls,.xlsx"
              disabled={busy}
              onChange={(event) =>
                handleFiles('statement', event.currentTarget.files?.[0] ?? null)
              }
            />
            <small>{statementFile?.name ?? 'Choose .xls or .xlsx'}</small>
          </label>
        </div>
        <button
          className="r4-button r4-primary"
          type="button"
          onClick={parseFiles}
          disabled={busy || !operationsFile || !statementFile}
        >
          {busy ? 'Working…' : 'Parse workbooks'}
        </button>
      </section>

      <section className="r4-card" aria-labelledby="steps-heading">
        <div className="r4-card-heading">
          <h2 id="steps-heading">How it works</h2>
        </div>
        <ol className="r4-steps">
          {[
            ['Upload', 'Select both Renta 4 workbook exports.'],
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
      </section>

      <section className="r4-privacy" aria-label="Privacy information">
        <strong>Privacy</strong>
        <p>
          Workbooks are parsed locally in this addon. Personal account details
          and report rows are not logged or sent to an external service.
        </p>
      </section>
        </div>
      )}

      {stage !== 'idle' && stage !== 'done' && mapping && (
        <section className="r4-card" aria-labelledby="review-heading">
          <div className="r4-section-heading">
            <div>
              <h2 id="review-heading">
                {stage === 'importing' ? 'Importing activities' : 'Review activities'}
              </h2>
              <p>
                {mapping.groups.length} rows found · {selected.size} groups
                selected · {selectedActivityCount} activities
              </p>
            </div>
            <button
              className="r4-button r4-secondary"
              type="button"
              onClick={selectAllImportable}
              disabled={busy}
            >
              Select ready
            </button>
          </div>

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

          <div className="r4-table-wrap">
            <table className="r4-table">
              <thead>
                <tr>
                  <th scope="col">Include</th>
                  <th scope="col">Date</th>
                  <th scope="col">Activity</th>
                  <th scope="col">Fund / asset symbol</th>
                  <th scope="col">Units</th>
                  <th scope="col">Unit price</th>
                  <th scope="col">Amount</th>
                  <th scope="col">Review</th>
                </tr>
              </thead>
              <tbody>
                {mapping.groups.map((group) => {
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
                    <tr
                      key={group.id}
                      className={
                        !group.importable
                          ? 'r4-row-blocked'
                          : group.isDraft
                            ? 'r4-row-draft'
                            : ''
                      }
                    >
                      <td>
                        <input
                          aria-label={`Include ${group.category} ${group.summary}`}
                          type="checkbox"
                          checked={selected.has(group.id)}
                          disabled={!group.importable || busy}
                          onChange={(event) =>
                            toggleGroup(group, event.currentTarget.checked)
                          }
                        />
                      </td>
                      <td>{group.date || '—'}</td>
                      <td>
                        <strong>{group.category}</strong>
                        <small className="r4-summary">{group.summary}</small>
                      </td>
                      <td>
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
                                {activity.symbolName ? (
                                  <input
                                    aria-label={`Asset symbol for ${activity.symbolName ?? activity.activityType}`}
                                    value={activity.symbol}
                                    disabled={busy}
                                    onChange={(event) => {
                                      updateSymbol(activity.symbolName!, event.currentTarget.value);
                                    }}
                                  />
                                ) : (
                                  '—'
                                )}
                              </label>
                            ))}
                          </div>
                        )}
                      </td>
                      <td>
                        {group.activities
                          .map((activity) =>
                            activity.quantity === undefined
                              ? ''
                              : String(activity.quantity),
                          )
                          .filter(Boolean)
                          .join(' / ') || '—'}
                      </td>
                      <td>
                        {group.activities
                          .map((activity) =>
                            activity.unitPrice === undefined
                              ? ''
                              : String(activity.unitPrice),
                          )
                          .filter(Boolean)
                          .join(' / ') || '—'}
                      </td>
                      <td>{formatAmount(group.amount)}</td>
                      <td>
                        {!group.importable ? (
                          <span>Review only</span>
                        ) : duplicate ? (
                          'Duplicate'
                        ) : invalid ? (
                          'Invalid'
                        ) : group.isDraft ? (
                          <span>Draft</span>
                        ) : (
                          <span>Ready</span>
                        )}
                        {group.reviewReason && <small className="r4-summary">{group.reviewReason}</small>}
                        {invalid && validationRows.flatMap((row) =>
                          Object.values(row.errors ?? {}).flat(),
                        ).map((message, index) => <small key={index} className="r4-summary">{message}</small>)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <p className="r4-hint">
            Unmatched complete fund operations can be imported as DRAFT
            activities for correction. Statement-only fund movements without
            operation units and price remain review-only. Fund conversions are
            created only when both operation legs uniquely match the transfer.
          </p>
          {validated && (
            <p className="r4-hint" role="status">
              Validation: {duplicateCount} duplicates · {invalidCount} invalid
              activities. Duplicates, invalid rows, and incomplete conversion pairs will not be imported.
            </p>
          )}
          <div className="r4-actions">
            <button
              className="r4-button r4-secondary"
              type="button"
              onClick={validateSelected}
              disabled={busy || selectedActivityCount === 0}
            >
              Check selected
            </button>
            <button
              className="r4-button r4-primary"
              type="button"
              onClick={importSelected}
              disabled={
                busy ||
                !validated ||
                selectValidatedActivities(validated).length === 0
              }
            >
              {stage === 'importing' ? 'Importing…' : 'Import selected'}
            </button>
          </div>
        </section>
      )}

      {stage === 'done' && (
        <div className="r4-centered r4-done">
          <h1>Import complete</h1>
          <div className="r4-stat-grid">
            <div><span>Total</span><strong>{importCounts.total}</strong></div>
            <div><span>Imported</span><strong className="r4-stat-success">{importCounts.imported}</strong></div>
            <div><span>Skipped</span><strong>{importCounts.skipped}</strong></div>
            <div><span>Duplicates</span><strong>{importCounts.duplicates}</strong></div>
          </div>
          {resultMessage && (
            <p className="r4-success" role="status">{resultMessage}</p>
          )}
          <button className="r4-button r4-secondary r4-reset" type="button" onClick={reset}>
            Import another file
          </button>
        </div>
      )}

      {error && (
        <p className="r4-alert" role="alert">
          {error}
        </p>
      )}
    </main>
  );
}
