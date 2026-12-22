import * as XLSX from '@e965/xlsx';
import type {
  CashMovement,
  FundTransfer,
  OperationKind,
  OperationRow,
  ParserDiagnostics,
  WorkbookIssue,
} from './types';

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

export function parseOperationsWorkbook(
  buffer: ArrayBuffer,
  reportCurrencyConfirmed = false,
): {
  operations: OperationRow[];
  issues: WorkbookIssue[];
} {
  const sheet = findSheet(readWorkbook(buffer), 'Operaciones');
  const header = findHeader(sheet, [
    'Fecha',
    'Tipo operación',
    'Participaciones',
    'Importe bruto',
  ]);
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
        summary: 'This row has no usable fund, positive units, or gross amount.',
        amount: grossAmount,
      });
      continue;
    }
    if (currencyAmount === undefined || Math.abs(currencyAmount - grossAmount) > 0.000001) {
      issues.push({
        key: `currency-operation-${rowIndex + 1}`,
        date,
        category: 'Unconfirmed fund currency',
        summary: 'Gross currency and euro amounts differ or are missing; review currency and units manually.',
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

    operations.push({
      key: occurrenceKey(base, occurrences, 'operation'),
      date,
      fundName: currentFund,
      currencyConfirmed: reportCurrencyConfirmed || /\bEUR\b/i.test(currentFund),
      direction: classification.direction,
      kind: classification.kind,
      operationLabel,
      quantity,
      currencyGrossAmount: currencyAmount,
      grossAmount,
      netAmount,
      commission: Math.abs(commission),
      withholding: Math.abs(withholding),
      rowNumber: rowIndex + 1,
    });
  }

  return { operations, issues };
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

export function parseRenta4Workbooks(
  operationsBuffer: ArrayBuffer,
  statementBuffer: ArrayBuffer,
) {
  const statement = parseStatementWorkbook(statementBuffer);
  const operations = parseOperationsWorkbook(operationsBuffer, true);
  const issues = [...operations.issues, ...statement.issues];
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
  };
  return { ...operations, ...statement, issues, parserDiagnostics };
}
