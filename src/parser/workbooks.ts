import * as XLSX from '@e965/xlsx';
import type {
  CashMovement,
  DateRange,
  FundIdentity,
  FundTransfer,
  OperationKind,
  OperationRow,
  OperationsSourceFormat,
  ParserDiagnostics,
  PeriodCompatibility,
  WorkbookIssue,
} from './types';
import {
  fundIdentityKey,
  isValidIsin,
  normalizeFundAlias,
  normalizeIsin,
} from '../fund-identity';

type Cell = unknown;
type SheetRows = Cell[][];
type WorkbookRows = Map<string, SheetRows>;

const normalize = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

const cellText = (value: Cell) =>
  typeof value === 'string' || typeof value === 'number'
    ? String(value).trim()
    : '';

function stableHash(value: string): string {
  let hash = 14695981039346656037n;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= BigInt(value.charCodeAt(index));
    hash = BigInt.asUintN(64, hash * 1099511628211n);
  }
  return hash.toString(36);
}

function occurrenceKey(base: string, counts: Map<string, number>, prefix: string) {
  const occurrence = (counts.get(base) ?? 0) + 1;
  counts.set(base, occurrence);
  return `${prefix}-${stableHash(base)}-${occurrence}`;
}

function readWorkbook(buffer: ArrayBuffer): WorkbookRows {
  try {
    const workbook = XLSX.read(new Uint8Array(buffer), {
      type: 'array',
      cellDates: true,
    });
    const sheets = new Map<string, SheetRows>();
    for (const name of workbook.SheetNames) {
      const sheet = workbook.Sheets[name];
      if (sheet) {
        sheets.set(
          normalize(name),
          XLSX.utils.sheet_to_json(sheet, {
            header: 1,
            raw: true,
            defval: '',
          }) as SheetRows,
        );
      }
    }
    return sheets;
  } catch {
    throw new Error('Unable to read the workbook. Choose a valid .xls or .xlsx file.');
  }
}

function findSheet(sheets: WorkbookRows, expectedName: string): SheetRows {
  const expected = normalize(expectedName);
  for (const [name, rows] of sheets) {
    if (name === expected || name.startsWith(`${expected} `)) return rows;
  }
  throw new Error(`Workbook is missing the "${expectedName}" sheet.`);
}

function findHeader(
  rows: SheetRows,
  required: string[],
): { rowIndex: number; columns: Map<string, number> } {
  for (let rowIndex = 0; rowIndex < Math.min(rows.length, 100); rowIndex += 1) {
    const labels = (rows[rowIndex] ?? []).map((value) => normalize(cellText(value)));
    if (!required.every((name) => labels.includes(normalize(name)))) continue;
    return {
      rowIndex,
      columns: new Map(labels.map((label, index) => [label, index])),
    };
  }
  throw new Error(`Unable to find the required columns: ${required.join(', ')}.`);
}

function getColumn(columns: Map<string, number>, ...names: string[]): number {
  for (const name of names) {
    const index = columns.get(normalize(name));
    if (index !== undefined) return index;
  }
  throw new Error(`Workbook is missing a required column: ${names[0]}.`);
}

function parseAmount(value: Cell): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return undefined;
  const text = value.trim().replace(/\s/g, '');
  if (!text) return undefined;
  const normalized =
    text.includes(',') && text.includes('.')
      ? text.replace(/\./g, '').replace(',', '.')
      : text.includes(',')
        ? text.replace(',', '.')
        : text;
  const amount = Number(normalized);
  return Number.isFinite(amount) ? amount : undefined;
}

function parseOptionalZeroAmount(value: Cell): number | undefined {
  const amount = parseAmount(value);
  if (amount !== undefined) return amount;
  return cellText(value) ? undefined : 0;
}

function parseDate(value: Cell): string | undefined {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return [
      value.getUTCFullYear(),
      String(value.getUTCMonth() + 1).padStart(2, '0'),
      String(value.getUTCDate()).padStart(2, '0'),
    ].join('-');
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = XLSX.SSF.parse_date_code(value);
    if (date) {
      return `${date.y}-${String(date.m).padStart(2, '0')}-${String(date.d).padStart(2, '0')}`;
    }
  }
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  const dayFirst = text.match(/^(\d{1,2})[/. -](\d{1,2})[/. -](\d{4})$/);
  if (dayFirst) {
    const [, day, month, year] = dayFirst;
    return validDate(`${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`);
  }
  const iso = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) {
    const [, year, month, day] = iso;
    return validDate(`${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`);
  }
  return undefined;
}

function validDate(value: string): string | undefined {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value
    ? undefined
    : value;
}

function isBlankRow(row: Cell[]): boolean {
  return row.every((cell) => cell === '' || cell === null || cell === undefined);
}

function parseOperationKind(
  label: string,
): { direction: 'BUY' | 'SELL'; kind: OperationKind } | undefined {
  const value = normalize(label);
  if (value.startsWith('suscripcion')) {
    return { direction: 'BUY', kind: 'CASH_BUY' };
  }
  if (value.startsWith('reembolso')) {
    return { direction: 'SELL', kind: 'CASH_SELL' };
  }
  if (value.startsWith('t. entrada')) {
    return { direction: 'BUY', kind: 'TRANSFER_IN' };
  }
  if (value.startsWith('t. salida')) {
    return { direction: 'SELL', kind: 'TRANSFER_OUT' };
  }
  return undefined;
}

function parseIntegratedOperationKind(
  label: string,
): { direction: 'BUY' | 'SELL'; kind: OperationKind } | undefined {
  switch (normalize(label)) {
    case 'suscripcion':
    case 'suscripcion nueva':
      return { direction: 'BUY', kind: 'CASH_BUY' };
    case 'reembolso':
    case 'reembolso total':
      return { direction: 'SELL', kind: 'CASH_SELL' };
    case 't. entrada (i)':
    case 't. entrada (i) nueva':
      return { direction: 'BUY', kind: 'TRANSFER_IN' };
    case 't. salida (i)':
    case 't. salida (i) total':
      return { direction: 'SELL', kind: 'TRANSFER_OUT' };
    default:
      return undefined;
  }
}

interface OperationsParseResult {
  operations: OperationRow[];
  issues: WorkbookIssue[];
  sourceFormat: OperationsSourceFormat;
  detectedManagers: string[];
  fundIdentities: FundIdentity[];
  valuationsIgnored: number;
}

function detectOperationsSource(
  rows: SheetRows,
): { sourceFormat: OperationsSourceFormat; header: ReturnType<typeof findHeader> } {
  const integratedTitle = rows.slice(0, 100).some((row) =>
    row.some((cell) =>
      normalize(cellText(cell)).includes('extractos de fondos integrados'),
    ),
  );
  try {
    const header = findHeader(rows, [
      'FECHA',
      'CONCEPTO',
      'PARTIS',
      'VALOR PARTI.',
      'IMP. BRUTO',
      'EFECT. DIVISA',
      'EFECT. EUR',
    ]);
    if (integratedTitle) {
      return {
        sourceFormat: 'INTEGRATED_FUND_STATEMENT',
        header,
      };
    }
  } catch {
    // Try the legacy schema below.
  }
  try {
    return {
      sourceFormat: 'LEGACY_OPERATIONS',
      header: findHeader(rows, [
        'Fecha',
        'Tipo operación',
        'Participaciones',
        'Importe bruto',
        'Estado',
      ]),
    };
  } catch {
    throw new Error(
      'Unsupported operations workbook. Choose a Renta 4 "Listado de Operaciones de Fondos de Inversión" or "Extractos de Fondos Integrados" report.',
    );
  }
}

function fingerprintValue(value: number): string {
  return (Math.round(value * 1e10) / 1e10).toFixed(10);
}

function canonicalOperationFingerprint(
  operation: Pick<
    OperationRow,
    | 'date'
    | 'fundName'
    | 'fundCurrency'
    | 'kind'
    | 'quantity'
    | 'grossAmount'
    | 'nativeCashAmount'
    | 'commission'
    | 'withholding'
  >,
): string {
  return [
    operation.date,
    normalizeFundAlias(operation.fundName),
    (operation.fundCurrency ?? 'EUR').trim().toUpperCase(),
    operation.kind,
    fingerprintValue(operation.quantity),
    fingerprintValue(operation.grossAmount),
    fingerprintValue(operation.nativeCashAmount ?? operation.grossAmount),
    fingerprintValue(Math.abs(operation.commission)),
    fingerprintValue(Math.abs(operation.withholding)),
  ].join('|');
}

function parseLegacyOperations(
  sheet: SheetRows,
  header: ReturnType<typeof findHeader>,
  reportCurrencyConfirmed: boolean,
): OperationsParseResult {
  const dateColumn = getColumn(header.columns, 'Fecha');
  const typeColumn = getColumn(header.columns, 'Tipo operación');
  const quantityColumn = getColumn(header.columns, 'Participaciones');
  const amountColumn = getColumn(header.columns, 'Importe bruto');
  const currencyAmountColumn = getColumn(header.columns, 'Importe bruto Div.');
  const statusColumn = getColumn(header.columns, 'Estado');
  const commissionColumn = header.columns.get(normalize('Comisión.'));
  const withholdingColumn = header.columns.get(normalize('Retención'));
  const netAmountColumn = header.columns.get(normalize('Importe neto'));
  const operations: OperationRow[] = [];
  const issues: WorkbookIssue[] = [];
  const occurrences = new Map<string, number>();
  let currentFund = '';

  for (let rowIndex = header.rowIndex + 1; rowIndex < sheet.length; rowIndex += 1) {
    const row = sheet[rowIndex] ?? [];
    if (isBlankRow(row)) continue;
    const date = parseDate(row[dateColumn]);
    if (!date) {
      const label = cellText(row[0]);
      if (label && row.slice(1).every((cell) => !cellText(cell))) currentFund = label;
      else if (cellText(row[typeColumn])) {
        issues.push({
          key: `invalid-date-operation-${rowIndex + 1}`,
          category: 'Invalid operation date',
          summary: 'The operation date is missing or invalid.',
        });
      }
      continue;
    }

    const operationLabel = cellText(row[typeColumn]);
    if (normalize(cellText(row[statusColumn])) !== 'validada') {
      issues.push({
        key: `status-operation-${rowIndex + 1}`,
        date,
        category: 'Unconfirmed fund operation',
        summary: 'Only validated operations can be imported.',
      });
      continue;
    }
    const classification = parseOperationKind(operationLabel);
    if (!classification) {
      issues.push({
        key: `operation-row-${rowIndex + 1}`,
        date,
        category: 'Unrecognized operation',
        summary: 'The operation type is not supported.',
      });
      continue;
    }

    const quantity = parseAmount(row[quantityColumn]);
    const grossAmount = parseAmount(row[amountColumn]);
    const currencyAmount = parseAmount(row[currencyAmountColumn]);
    if (!currentFund || !quantity || quantity <= 0 || !grossAmount || grossAmount <= 0) {
      issues.push({
        key: `incomplete-operation-${rowIndex + 1}`,
        date,
        category: 'Incomplete fund operation',
        summary:
          'This row has no usable fund, positive units, or gross amount.',
        amount: grossAmount,
      });
      continue;
    }
    if (currencyAmount === undefined || Math.abs(currencyAmount - grossAmount) > 0.000001) {
      issues.push({
        key: `currency-operation-${rowIndex + 1}`,
        date,
        category: 'Unconfirmed fund currency',
        summary:
          'Gross currency and euro amounts differ or are missing; review currency and units manually.',
        amount: grossAmount,
      });
      continue;
    }

    const commission = parseAmount(
      commissionColumn === undefined ? '' : row[commissionColumn],
    );
    const withholding = parseAmount(
      withholdingColumn === undefined ? '' : row[withholdingColumn],
    );
    if (commission === undefined || withholding === undefined) {
      issues.push({
        key: `charges-operation-${rowIndex + 1}`,
        date,
        category: 'Incomplete fund charges',
        summary: 'Commission or withholding is missing or invalid.',
        amount: grossAmount,
      });
      continue;
    }
    const netAmount =
      netAmountColumn === undefined
        ? undefined
        : parseAmount(row[netAmountColumn]);
    const sourceFormat = 'LEGACY_OPERATIONS' as const;
    const fundCurrency = 'EUR';
    const identityKey = fundIdentityKey({
      sourceFormat,
      fundName: currentFund,
      fundCurrency,
    });
    const base = [
      date,
      normalize(currentFund),
      classification.kind,
      normalize(operationLabel),
      quantity,
      grossAmount,
      commission,
      withholding,
    ].join('|');
    const canonicalFingerprint = canonicalOperationFingerprint({
      date,
      fundName: currentFund,
      fundCurrency,
      kind: classification.kind,
      quantity,
      grossAmount,
      nativeCashAmount: currencyAmount,
      commission,
      withholding,
    });

    operations.push({
      key: occurrenceKey(base, occurrences, 'operation'),
      date,
      fundName: currentFund,
      fundCurrency,
      sourceFormat,
      fundIdentityKey: identityKey,
      currencyConfirmed:
        reportCurrencyConfirmed || /\bEUR\b/i.test(currentFund),
      direction: classification.direction,
      kind: classification.kind,
      operationLabel,
      quantity,
      reportUnitPrice: roundOperationPrice(grossAmount / quantity),
      currencyGrossAmount: currencyAmount,
      grossAmount,
      grossAccountAmount: grossAmount,
      nativeCashAmount: currencyAmount,
      eurCashAmount: grossAmount,
      fxRate: 1,
      netAmount,
      commission: Math.abs(commission),
      withholding: Math.abs(withholding),
      rowNumber: rowIndex + 1,
      sourceRowNumber: rowIndex + 1,
      canonicalFingerprint,
    });
  }

  return {
    operations,
    issues,
    sourceFormat: 'LEGACY_OPERATIONS',
    detectedManagers: [],
    fundIdentities: uniqueOperationIdentities(operations),
    valuationsIgnored: 0,
  };
}

function roundOperationPrice(value: number): number {
  return Math.round(value * 1e10) / 1e10;
}

function uniqueOperationIdentities(operations: OperationRow[]): FundIdentity[] {
  const identities = new Map<string, FundIdentity>();
  for (const operation of operations) {
    const key = operation.fundIdentityKey ??
      fundIdentityKey({
        sourceFormat: operation.sourceFormat ?? 'LEGACY_OPERATIONS',
        fundName: operation.fundName,
        fundCurrency: operation.fundCurrency ?? 'EUR',
        fundIsin: operation.fundIsin,
        fundManager: operation.fundManager,
      });
    if (!identities.has(key)) {
      identities.set(key, {
        key,
        fundName: operation.fundName,
        fundManager: operation.fundManager,
        fundIsin: operation.fundIsin,
        fundCurrency: operation.fundCurrency ?? 'EUR',
        sourceFormat: operation.sourceFormat ?? 'LEGACY_OPERATIONS',
      });
    }
  }
  return [...identities.values()];
}

function parseIntegratedOperations(
  sheet: SheetRows,
  header: ReturnType<typeof findHeader>,
): OperationsParseResult {
  const dateColumn = getColumn(header.columns, 'FECHA');
  const conceptColumn = getColumn(header.columns, 'CONCEPTO');
  const quantityColumn = getColumn(header.columns, 'PARTIS');
  const priceColumn = getColumn(header.columns, 'VALOR PARTI.');
  const grossColumn = getColumn(header.columns, 'IMP. BRUTO');
  const commissionColumn = getColumn(header.columns, 'COMIS. FONDOS');
  const withholdingColumn = getColumn(header.columns, 'RETENCIÓN');
  const nativeCashColumn = getColumn(header.columns, 'EFECT. DIVISA');
  const eurCashColumn = getColumn(header.columns, 'EFECT. EUR');
  const operations: OperationRow[] = [];
  const issues: WorkbookIssue[] = [];
  const occurrences = new Map<string, number>();
  const managers = new Set<string>();
  const identities = new Map<string, FundIdentity>();
  const isinOwners = new Map<string, string>();
  let currentManager: string | undefined;
  let currentFund: FundIdentity | undefined;
  let valuationsIgnored = 0;

  for (let rowIndex = header.rowIndex + 1; rowIndex < sheet.length; rowIndex += 1) {
    const row = sheet[rowIndex] ?? [];
    if (isBlankRow(row)) continue;
    const populated = row.map((cell) => cellText(cell));
    const date = parseDate(row[dateColumn]);
    const concept = cellText(row[conceptColumn]);
    const conceptNormalized = normalize(concept);
    const labels = row.map((cell) => normalize(cellText(cell)));
    if (
      [
        'fecha',
        'concepto',
        'partis',
        'valor parti.',
        'imp. bruto',
        'efect. divisa',
        'efect. eur',
      ].every((label) => labels.includes(label))
    ) {
      continue;
    }

    if (
      conceptNormalized === 'valoracion' ||
      conceptNormalized === 'valoración'
    ) {
      valuationsIgnored += 1;
      continue;
    }
    if (
      normalize(populated[0] ?? '').startsWith('valoracion total fondos') ||
      conceptNormalized.startsWith('valoracion total fondos')
    ) {
      continue;
    }

    if (!date) {
      const first = populated[0] ?? '';
      const second = populated[1] ?? '';
      const third = populated[2] ?? '';
      const firstOnly =
        !!first && populated.slice(1).every((value) => !value);
      if (firstOnly) {
        if (normalize(first).includes('valoracion total fondos')) continue;
        currentManager = first;
        currentFund = undefined;
        managers.add(first);
        continue;
      }

      const possibleCurrency = second.trim().toUpperCase();
      const looksLikeFundHeader =
        !!first &&
        (Boolean(second) || Boolean(third)) &&
        /^[A-Z]{3}$/.test(possibleCurrency);
      if (looksLikeFundHeader) {
        const isin = third ? normalizeIsin(third) : '';
        if (!isin) {
          issues.push({
            key: `missing-isin-${rowIndex + 1}`,
            category: 'Missing fund ISIN',
            summary: `The fund header for "${first}" has no broker ISIN.`,
          });
        } else if (!isValidIsin(isin)) {
          issues.push({
            key: `invalid-isin-${rowIndex + 1}`,
            category: 'Invalid fund ISIN',
            summary: `The broker ISIN "${isin}" is invalid.`,
          });
        } else {
          const owner = `${first}|${possibleCurrency}|${currentManager ?? ''}`;
          const previousOwner = isinOwners.get(isin);
          if (previousOwner) {
            issues.push({
              key: `duplicate-isin-${rowIndex + 1}`,
              category: 'Duplicate fund ISIN',
              summary:
                previousOwner === owner
                  ? `ISIN "${isin}" appears in duplicate fund headers.`
                  : `ISIN "${isin}" appears in more than one fund identity.`,
            });
          } else {
            isinOwners.set(isin, owner);
          }
        }
        const identityWithoutKey = {
          fundName: first,
          fundManager: currentManager,
          fundIsin: isin || undefined,
          fundCurrency: possibleCurrency,
          sourceFormat: 'INTEGRATED_FUND_STATEMENT' as const,
        };
        currentFund = {
          ...identityWithoutKey,
          key: fundIdentityKey(identityWithoutKey),
        };
        identities.set(currentFund.key, currentFund);
        continue;
      }

      issues.push({
        key: `unrecognized-integrated-row-${rowIndex + 1}`,
        category: 'Unrecognized integrated row',
        summary: 'The nonblank row is not a manager, fund header, operation, valuation, or total.',
      });
      continue;
    }

    const classification = parseIntegratedOperationKind(concept);
    if (!classification) {
      issues.push({
        key: `operation-row-${rowIndex + 1}`,
        date,
        category: 'Unrecognized operation',
        summary: `The integrated operation concept "${concept}" is not supported.`,
      });
      continue;
    }
    if (!currentFund) {
      issues.push({
        key: `missing-fund-context-${rowIndex + 1}`,
        date,
        category: 'Missing fund context',
        summary: 'The operation has no preceding integrated fund header.',
      });
      continue;
    }

    const quantity = parseAmount(row[quantityColumn]);
    const reportUnitPrice = parseAmount(row[priceColumn]);
    const gross = parseAmount(row[grossColumn]);
    const commission = parseOptionalZeroAmount(row[commissionColumn]);
    const withholding = parseOptionalZeroAmount(row[withholdingColumn]);
    const nativeCashAmount = parseAmount(row[nativeCashColumn]);
    const eurCashAmount = parseAmount(row[eurCashColumn]);
    if (
      quantity === undefined || quantity <= 0 ||
      reportUnitPrice === undefined || reportUnitPrice <= 0 ||
      gross === undefined || gross <= 0 ||
      commission === undefined ||
      withholding === undefined ||
      nativeCashAmount === undefined || nativeCashAmount <= 0 ||
      eurCashAmount === undefined || eurCashAmount <= 0
    ) {
      issues.push({
        key: `incomplete-operation-${rowIndex + 1}`,
        date,
        category: 'Incomplete fund operation',
        summary:
          'The integrated row has no usable fund, positive units/price/amount, or complete charges.',
        amount: gross,
      });
      continue;
    }
    if (Math.abs(gross - eurCashAmount) > 0.000001) {
      issues.push({
        key: `gross-eur-operation-${rowIndex + 1}`,
        date,
        category: 'Inconsistent integrated EUR amount',
        summary: 'IMP. BRUTO and EFECT. EUR must agree for fund operations.',
        amount: gross,
      });
      continue;
    }
    if (
      currentFund.fundCurrency === 'EUR' &&
      Math.abs(nativeCashAmount - eurCashAmount) > 0.000001
    ) {
      issues.push({
        key: `native-eur-operation-${rowIndex + 1}`,
        date,
        category: 'Inconsistent EUR fund amount',
        summary:
          'EFECT. DIVISA and EFECT. EUR must agree for an EUR fund.',
        amount: eurCashAmount,
      });
      continue;
    }

    const grossCurrencyAmount = Math.abs(nativeCashAmount);
    const fxRate =
      currentFund.fundCurrency === 'EUR'
        ? 1
        : eurCashAmount / grossCurrencyAmount;
    if (!Number.isFinite(fxRate) || fxRate <= 0) {
      issues.push({
        key: `fx-operation-${rowIndex + 1}`,
        date,
        category: 'Invalid integrated FX rate',
        summary: 'The EUR/native amount pair cannot produce a valid implied FX rate.',
        amount: eurCashAmount,
      });
      continue;
    }

    const base = [
      date,
      currentFund.key,
      classification.kind,
      quantity,
      reportUnitPrice,
      gross,
      grossCurrencyAmount,
      commission,
      withholding,
    ].join('|');
    const canonicalFingerprint = canonicalOperationFingerprint({
      date,
      fundName: currentFund.fundName,
      fundCurrency: currentFund.fundCurrency,
      kind: classification.kind,
      quantity,
      grossAmount: gross,
      nativeCashAmount: grossCurrencyAmount,
      commission,
      withholding,
    });
    operations.push({
      key: occurrenceKey(base, occurrences, 'integrated-operation'),
      date,
      fundName: currentFund.fundName,
      fundManager: currentFund.fundManager,
      fundIsin: currentFund.fundIsin,
      fundCurrency: currentFund.fundCurrency,
      sourceFormat: 'INTEGRATED_FUND_STATEMENT',
      fundIdentityKey: currentFund.key,
      currencyConfirmed: true,
      direction: classification.direction,
      kind: classification.kind,
      operationLabel: concept,
      quantity,
      reportUnitPrice,
      currencyGrossAmount: grossCurrencyAmount,
      grossAmount: gross,
      grossAccountAmount: gross,
      nativeCashAmount: grossCurrencyAmount,
      eurCashAmount,
      fxRate,
      commission: Math.abs(commission),
      withholding: Math.abs(withholding),
      rowNumber: rowIndex + 1,
      sourceRowNumber: rowIndex + 1,
      canonicalFingerprint,
    });
  }

  return {
    operations,
    issues,
    sourceFormat: 'INTEGRATED_FUND_STATEMENT',
    detectedManagers: [...managers],
    fundIdentities: [...identities.values()],
    valuationsIgnored,
  };
}

export function parseOperationsWorkbook(
  buffer: ArrayBuffer,
  reportCurrencyConfirmed = false,
): OperationsParseResult {
  const sheet = findSheet(readWorkbook(buffer), 'Operaciones');
  const detected = detectOperationsSource(sheet);
  return detected.sourceFormat === 'INTEGRATED_FUND_STATEMENT'
    ? parseIntegratedOperations(sheet, detected.header)
    : parseLegacyOperations(sheet, detected.header, reportCurrencyConfirmed);
}

function hasEuroLabel(sheets: WorkbookRows): boolean {
  for (const rows of sheets.values()) {
    for (const row of rows.slice(0, 12)) {
      if (row.some((cell) => normalize(cellText(cell)).includes('datos en euros'))) {
        return true;
      }
    }
  }
  return false;
}

function classifyCashMovement(
  concept: string,
): { category: CashMovement['category']; fundName?: string } | undefined {
  const label = normalize(concept);
  if (label.startsWith('transf. recibida') || label.startsWith('transferencia recibida')) {
    return { category: 'deposit' };
  }
  if (label.startsWith('transf. emitida') || label.startsWith('transferencia emitida')) {
    return { category: 'withdrawal' };
  }
  if (label.startsWith('compra de ')) {
    return { category: 'purchase', fundName: concept.trim().slice('COMPRA DE '.length).trim() };
  }
  if (label.startsWith('venta de ')) {
    return { category: 'sale', fundName: concept.trim().slice('VENTA DE '.length).trim() };
  }
  if (label.startsWith('comision custodia') || label.startsWith('comision de custodia')) {
    return { category: 'fee' };
  }
  if (label.startsWith('iva custodia')) return { category: 'fee' };
  if (label.startsWith('retencion a cuenta ')) {
    return { category: 'tax', fundName: concept.trim().slice('RETENCION A CUENTA '.length).trim() };
  }
  return undefined;
}

export function parseStatementWorkbook(buffer: ArrayBuffer): {
  cashMovements: CashMovement[];
  transfers: FundTransfer[];
  issues: WorkbookIssue[];
} {
  const sheets = readWorkbook(buffer);
  if (!hasEuroLabel(sheets)) {
    throw new Error('The statement must be explicitly labelled in euros (EUR).');
  }

  const cashSheet = findSheet(sheets, 'Saldo en Divisa');
  const cashHeader = findHeader(cashSheet, ['Fecha', 'Concepto', 'Movimientos']);
  const cashDateColumn = getColumn(cashHeader.columns, 'Fecha');
  const conceptColumn = getColumn(cashHeader.columns, 'Concepto');
  const movementColumn = getColumn(cashHeader.columns, 'Movimientos');
  const cashMovements: CashMovement[] = [];
  const issues: WorkbookIssue[] = [];
  const cashOccurrences = new Map<string, number>();

  for (let rowIndex = cashHeader.rowIndex + 1; rowIndex < cashSheet.length; rowIndex += 1) {
    const row = cashSheet[rowIndex] ?? [];
    if (isBlankRow(row)) continue;
    const dateText = normalize(cellText(row[cashDateColumn]));
    const concept = cellText(row[conceptColumn]);
    const conceptText = normalize(concept);
    if (
      dateText.startsWith('saldo anterior') ||
      dateText.startsWith('saldo final') ||
      conceptText.startsWith('saldo anterior') ||
      conceptText.startsWith('saldo final') ||
      conceptText === 'asiento de apertura'
    ) {
      continue;
    }
    const date = parseDate(row[cashDateColumn]);
    const amount = parseAmount(row[movementColumn]);
    if (!date || amount === undefined) {
      if (cellText(row[cashDateColumn]) || cellText(row[movementColumn])) {
        issues.push({
          key: `invalid-cash-${rowIndex + 1}`,
          category: 'Incomplete cash movement',
          summary: 'The cash movement date or amount is missing or invalid.',
        });
      }
      continue;
    }
    if (amount === 0) continue;

    const classified = classifyCashMovement(concept);
    const base = [
      date,
      classified?.category ?? 'other',
      normalize(classified?.fundName ?? ''),
      Math.abs(amount),
    ].join('|');
    const key = occurrenceKey(base, cashOccurrences, 'cash');

    if (!classified) {
      issues.push({
        key,
        date,
        category: 'Unrecognized statement movement',
        summary: 'This dated cash movement needs manual classification.',
        amount: Math.abs(amount),
      });
      continue;
    }
    cashMovements.push({
      key,
      date,
      category: classified.category,
      fundName: classified.fundName,
      amount,
      rowNumber: rowIndex + 1,
    });
  }

  const transferSheet = findSheet(sheets, 'Trasp. Fondos');
  const transferHeader = findHeader(transferSheet, [
    'Fecha',
    'Fondo destino',
    'Fondo origen',
    'Importe',
  ]);
  const transferDateColumn = getColumn(transferHeader.columns, 'Fecha');
  const destinationColumn = getColumn(transferHeader.columns, 'Fondo destino');
  const sourceColumn = getColumn(transferHeader.columns, 'Fondo origen');
  const transferAmountColumn = getColumn(transferHeader.columns, 'Importe');
  const transfers: FundTransfer[] = [];
  const transferOccurrences = new Map<string, number>();

  for (
    let rowIndex = transferHeader.rowIndex + 1;
    rowIndex < transferSheet.length;
    rowIndex += 1
  ) {
    const row = transferSheet[rowIndex] ?? [];
    const date = parseDate(row[transferDateColumn]);
    if (!date) continue;
    const destinationFund = cellText(row[destinationColumn]);
    const sourceFund = cellText(row[sourceColumn]);
    const amount = parseAmount(row[transferAmountColumn]);
    if (!destinationFund || !sourceFund || amount === undefined || amount <= 0) {
      issues.push({
        key: `incomplete-transfer-${rowIndex + 1}`,
        date,
        category: 'Incomplete fund transfer',
        summary: 'This transfer row is missing a fund or positive amount.',
        amount,
      });
      continue;
    }
    const base = [
      date,
      normalize(destinationFund),
      normalize(sourceFund),
      amount,
    ].join('|');
    transfers.push({
      key: occurrenceKey(base, transferOccurrences, 'transfer'),
      date,
      destinationFund,
      sourceFund,
      amount,
      rowNumber: rowIndex + 1,
    });
  }

  return { cashMovements, transfers, issues };
}

function dedupeByKey<T extends { key: string }>(
  groups: T[][],
): { rows: T[]; skipped: number } {
  const seen = new Set<string>();
  const rows: T[] = [];
  let skipped = 0;
  for (const group of groups) {
    const groupKeys = new Set(group.map((row) => row.key));
    for (const row of group) {
      if (seen.has(row.key)) {
        skipped += 1;
        continue;
      }
      rows.push(row);
    }
    for (const key of groupKeys) seen.add(key);
  }
  return { rows, skipped };
}

export function parseRenta4Workbooks(
  operationsBuffer: ArrayBuffer,
  statementBuffer: ArrayBuffer,
) {
  return parseRenta4WorkbookSet([operationsBuffer], [statementBuffer]);
}

// Merges several same-account reports (e.g. one per year) so fund switches whose
// legs fall on either side of a year boundary can be paired in a single run.
// Row keys are content hashes that include the date, so a row repeated by
// overlapping files is dropped, while repeated rows inside one file are kept.
export function parseRenta4WorkbookSet(
  operationsBuffers: ArrayBuffer[],
  statementBuffers: ArrayBuffer[],
) {
  if (operationsBuffers.length === 0 || statementBuffers.length === 0) {
    throw new Error('At least one operations file and one statement file are required.');
  }
  const multiple = operationsBuffers.length + statementBuffers.length > 2;
  const statements = statementBuffers.map((buffer) =>
    parseStatementWorkbook(buffer),
  );
  const parsedOperations = operationsBuffers.map((buffer) =>
    parseOperationsWorkbook(buffer, true),
  );
  const mergedOperations = dedupeByKey(
    parsedOperations.map((result) => result.operations),
  );
  const mergedCash = dedupeByKey(statements.map((result) => result.cashMovements));
  const mergedTransfers = dedupeByKey(statements.map((result) => result.transfers));
  const identities = new Map<string, FundIdentity>();
  for (const result of parsedOperations) {
    for (const identity of result.fundIdentities) {
      if (!identities.has(identity.key)) identities.set(identity.key, identity);
    }
  }
  const prefixIssues = (issues: WorkbookIssue[], label: string, index: number) =>
    multiple
      ? issues.map((issue) => ({ ...issue, key: `${label}${index + 1}:${issue.key}` }))
      : issues;
  const operations = {
    operations: mergedOperations.rows,
    issues: parsedOperations.flatMap((result, index) =>
      prefixIssues(result.issues, 'ops', index),
    ),
    sourceFormat: parsedOperations.some(
      (result) => result.sourceFormat === 'INTEGRATED_FUND_STATEMENT',
    )
      ? ('INTEGRATED_FUND_STATEMENT' as const)
      : parsedOperations[0]!.sourceFormat,
    detectedManagers: [
      ...new Set(parsedOperations.flatMap((result) => result.detectedManagers)),
    ],
    fundIdentities: [...identities.values()],
    valuationsIgnored: parsedOperations.reduce(
      (total, result) => total + result.valuationsIgnored,
      0,
    ),
  };
  const statement = {
    cashMovements: mergedCash.rows,
    transfers: mergedTransfers.rows,
    issues: statements.flatMap((result, index) =>
      prefixIssues(result.issues, 'stmt', index),
    ),
  };
  const operationsDateRange = dateRange(
    operations.operations.map((operation) => operation.date),
  );
  const cashStatementDateRange = dateRange(
    statement.cashMovements.map((movement) => movement.date),
  );
  const statementTransfersDateRange = dateRange(
    statement.transfers.map((transfer) => transfer.date),
  );
  const statementDateRange = combineDateRanges(
    cashStatementDateRange,
    statementTransfersDateRange,
  );
  const periodCompatibility = compareDateRanges(
    operationsDateRange,
    statementDateRange,
  );
  const periodIssues: WorkbookIssue[] = [];
  if (
    operations.sourceFormat === 'INTEGRATED_FUND_STATEMENT' &&
    periodCompatibility === 'DISJOINT' &&
    operationsDateRange &&
    statementDateRange
  ) {
    periodIssues.push({
      key: 'period-mismatch-disjoint',
      category: 'Report period mismatch',
      summary:
        `Operations cover ${operationsDateRange.from} to ${operationsDateRange.to}, ` +
        `but the statement covers ${statementDateRange.from} to ${statementDateRange.to}. ` +
        'Select a same-period Extracto de Patrimonio before mapping activities.',
    });
  } else if (
    operations.sourceFormat === 'INTEGRATED_FUND_STATEMENT' &&
    periodCompatibility === 'PARTIAL_OVERLAP' &&
    operationsDateRange &&
    statementDateRange
  ) {
    periodIssues.push({
      key: 'period-mismatch-partial',
      category: 'Partial report-period overlap',
      summary:
        `Operations cover ${operationsDateRange.from} to ${operationsDateRange.to}, ` +
        `while the statement covers ${statementDateRange.from} to ${statementDateRange.to}. ` +
        'Review intentionally uncovered boundaries before importing.',
    });
  }
  const issues = [
    ...operations.issues,
    ...statement.issues,
    ...periodIssues,
  ];
  const fundIdentities = operations.fundIdentities;
  const validIsins = fundIdentities.filter(
    (identity) => identity.fundIsin && isValidIsin(identity.fundIsin),
  );
  const parserDiagnostics: ParserDiagnostics = {
    operations: operations.operations.length,
    transferOut: operations.operations.filter(
      (operation) => operation.kind === 'TRANSFER_OUT',
    ).length,
    transferIn: operations.operations.filter(
      (operation) => operation.kind === 'TRANSFER_IN',
    ).length,
    cashBuys: operations.operations.filter(
      (operation) => operation.kind === 'CASH_BUY',
    ).length,
    cashSells: operations.operations.filter(
      (operation) => operation.kind === 'CASH_SELL',
    ).length,
    cashMovements: statement.cashMovements.length,
    statementTransfers: statement.transfers.length,
    issues: issues.length,
    operationsSourceFormat: operations.sourceFormat,
    operationsDateRange,
    cashStatementDateRange,
    statementTransfersDateRange,
    statementDateRange,
    periodCompatibility,
    detectedManagers: operations.detectedManagers,
    fundIdentities,
    fundIdentityCount: fundIdentities.length,
    isinCount: fundIdentities.filter((identity) => identity.fundIsin).length,
    validIsinCount: validIsins.length,
    missingIsinCount:
      operations.sourceFormat === 'INTEGRATED_FUND_STATEMENT'
        ? fundIdentities.filter((identity) => !identity.fundIsin).length
        : 0,
    invalidIsinCount:
      operations.sourceFormat === 'INTEGRATED_FUND_STATEMENT'
        ? fundIdentities.filter(
            (identity) =>
              identity.fundIsin && !isValidIsin(identity.fundIsin),
          ).length
        : 0,
    valuationsIgnored: operations.valuationsIgnored,
    nativeCurrencies: [
      ...new Set(
        fundIdentities
          .map((identity) => identity.fundCurrency)
          .filter(Boolean),
      ),
    ].sort(),
    mergedFiles: operationsBuffers.length + statementBuffers.length,
    duplicateRowsSkipped:
      mergedOperations.skipped + mergedCash.skipped + mergedTransfers.skipped,
    nonEurOperations: operations.operations.filter(
      (operation) =>
        operation.fundCurrency &&
        operation.fundCurrency.toUpperCase() !== 'EUR',
    ).length,
  };
  return { ...operations, ...statement, issues, parserDiagnostics };
}

function dateRange(dates: string[]): DateRange | undefined {
  if (dates.length === 0) return undefined;
  const sorted = [...dates].sort();
  return { from: sorted[0]!, to: sorted[sorted.length - 1]! };
}

function combineDateRanges(
  ...ranges: Array<DateRange | undefined>
): DateRange | undefined {
  const available = ranges.filter((range): range is DateRange => !!range);
  if (available.length === 0) return undefined;
  return {
    from: available.map((range) => range.from).sort()[0]!,
    to: available.map((range) => range.to).sort().at(-1)!,
  };
}

function compareDateRanges(
  operations: DateRange | undefined,
  statement: DateRange | undefined,
): PeriodCompatibility {
  if (!operations || !statement) return 'UNKNOWN';
  if (operations.from > statement.to || statement.from > operations.to) {
    return 'DISJOINT';
  }
  if (
    operations.from === statement.from &&
    operations.to === statement.to
  ) {
    return 'SAME_PERIOD';
  }
  return 'PARTIAL_OVERLAP';
}
