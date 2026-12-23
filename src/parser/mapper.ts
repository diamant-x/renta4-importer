import type { ActivityType } from '@wealthfolio/addon-sdk';
import type {
  ActivityDraft,
  CashMovement,
  FundTransfer,
  MappingDiagnostics,
  MappingResult,
  OperationRow,
  ParserDiagnostics,
  ReviewGroup,
  TransferMetadata,
  WorkbookIssue,
} from './types';
import { activityTypeLabel } from './types';
import {
  isValidIsin,
  normalizeFundAlias,
  operationFundIdentity,
} from '../fund-identity';
import type { FundActivityDraft } from '../fund-resolution';

const normalize = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
const normalizeFund = (value: string) =>
  normalizeFundAlias(value);

const roundPrice = (value: number) => Math.round(value * 1e10) / 1e10;
const roundAmount = (value: number) => Math.round(value * 100) / 100;
const amountClose = (left: number, right: number) => Math.abs(left - right) <= 0.02;
const amountExact = (left: number, right: number) =>
  Math.abs(left - right) <= 0.000001;

function assignGlobalOneToOne<Left, Right>(
  leftItems: Left[],
  getCandidates: (left: Left) => Right[],
  leftKey: (left: Left) => string,
  rightKey: (right: Right) => string,
  compareLeft: (left: Left, right: Left) => number,
  compareRight: (left: Right, right: Right, owner: Left) => number,
): Map<string, Right> {
  const orderedLeft = [...leftItems].sort(compareLeft);
  const candidatesByLeft = new Map(
    orderedLeft.map((left) => [
      leftKey(left),
      [...getCandidates(left)].sort((a, b) => compareRight(a, b, left)),
    ]),
  );
  const rightByKey = new Map(
    [...candidatesByLeft.values()]
      .flat()
      .map((right) => [rightKey(right), right]),
  );
  const matchedRightToLeft = new Map<string, Left>();

  const assign = (left: Left, visitedRight: Set<string>): boolean => {
    const candidates = candidatesByLeft.get(leftKey(left)) ?? [];
    for (const right of candidates) {
      const candidateKey = rightKey(right);
      if (matchedRightToLeft.has(candidateKey)) continue;
      matchedRightToLeft.set(candidateKey, left);
      return true;
    }
    for (const right of candidates) {
      const candidateKey = rightKey(right);
      if (visitedRight.has(candidateKey)) continue;
      visitedRight.add(candidateKey);
      const previous = matchedRightToLeft.get(candidateKey);
      if (!previous || assign(previous, visitedRight)) {
        matchedRightToLeft.set(candidateKey, left);
        return true;
      }
    }
    return false;
  };

  for (const left of orderedLeft) {
    assign(left, new Set());
  }

  const matches = new Map<string, Right>();
  for (const [matchedRight, left] of matchedRightToLeft) {
    const operation = rightByKey.get(matchedRight);
    if (operation) matches.set(leftKey(left), operation);
  }

  return matches;
}

function assignMinimumCostOneToOne<Left, Right>(
  leftItems: Left[],
  rightItems: Right[],
  leftKey: (left: Left) => string,
  getCost: (left: Left, right: Right, rightRank: number) => number | undefined,
  compareLeft: (left: Left, right: Left) => number,
  compareRight: (left: Right, right: Right) => number,
): Map<string, Right> {
  if (leftItems.length === 0 || rightItems.length === 0) return new Map();

  const orderedLeft = [...leftItems].sort(compareLeft);
  const orderedRight = [...rightItems].sort(compareRight);
  const candidateCosts = orderedLeft.map((left) =>
    orderedRight.map((right, rank) => getCost(left, right, rank)),
  );
  const maximumRealCost = Math.max(
    0,
    ...candidateCosts.flatMap((costs) =>
      costs.filter((cost): cost is number => cost !== undefined),
    ),
  );
  const unmatchedCost = (maximumRealCost + 1) * (orderedLeft.length + 1);
  const columnCount = orderedRight.length + orderedLeft.length;
  const costs = candidateCosts.map((row) => [
    ...row.map((cost) => cost ?? unmatchedCost),
    ...Array.from({ length: orderedLeft.length }, () => unmatchedCost),
  ]);

  const leftPotential = Array<number>(orderedLeft.length + 1).fill(0);
  const rightPotential = Array<number>(columnCount + 1).fill(0);
  const assignedRow = Array<number>(columnCount + 1).fill(0);
  const previousColumn = Array<number>(columnCount + 1).fill(0);

  for (let row = 1; row <= orderedLeft.length; row += 1) {
    assignedRow[0] = row;
    const minimum = Array<number>(columnCount + 1).fill(
      Number.POSITIVE_INFINITY,
    );
    const visited = Array<boolean>(columnCount + 1).fill(false);
    let column = 0;
    do {
      visited[column] = true;
      const currentRow = assignedRow[column];
      let delta = Number.POSITIVE_INFINITY;
      let nextColumn = 0;
      for (let candidateColumn = 1;
        candidateColumn <= columnCount;
        candidateColumn += 1
      ) {
        if (visited[candidateColumn]) continue;
        const reducedCost =
          costs[currentRow - 1]![candidateColumn - 1]! -
          leftPotential[currentRow]! -
          rightPotential[candidateColumn]!;
        if (reducedCost < minimum[candidateColumn]!) {
          minimum[candidateColumn] = reducedCost;
          previousColumn[candidateColumn] = column;
        }
        if (minimum[candidateColumn]! < delta) {
          delta = minimum[candidateColumn]!;
          nextColumn = candidateColumn;
        }
      }
      for (let candidateColumn = 0;
        candidateColumn <= columnCount;
        candidateColumn += 1
      ) {
        if (visited[candidateColumn]) {
          leftPotential[assignedRow[candidateColumn]!] += delta;
          rightPotential[candidateColumn] -= delta;
        } else {
          minimum[candidateColumn] -= delta;
        }
      }
      column = nextColumn;
    } while (assignedRow[column] !== 0);

    while (column !== 0) {
      const priorColumn = previousColumn[column]!;
      assignedRow[column] = assignedRow[priorColumn]!;
      column = priorColumn;
    }
  }

  const matches = new Map<string, Right>();
  for (let column = 1; column <= orderedRight.length; column += 1) {
    const row = assignedRow[column] - 1;
    if (row < 0 || row >= orderedLeft.length) continue;
    if (candidateCosts[row]![column - 1] === undefined) continue;
    matches.set(
      leftKey(orderedLeft[row]!),
      orderedRight[column - 1]!,
    );
  }
  return matches;
}

function daysBetween(left: string, right: string): number {
  const leftTime = Date.parse(`${left}T00:00:00Z`);
  const rightTime = Date.parse(`${right}T00:00:00Z`);
  return Math.abs(leftTime - rightTime) / 86_400_000;
}

function fundSymbol(name: string): string {
  const normalizedName = normalize(name);
  let hash = 14695981039346656037n;
  for (let index = 0; index < normalizedName.length; index += 1) {
    hash ^= BigInt(normalizedName.charCodeAt(index));
    hash = BigInt.asUintN(64, hash * 1099511628211n);
  }
  const slug = normalizedName
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 14)
    .toUpperCase();
  return `R4-${slug || 'FUND'}-${hash.toString(36).toUpperCase()}`;
}

function makeGroup(
  id: string,
  date: string,
  category: string,
  summary: string,
  activities: ActivityDraft[],
  options: {
    amount?: number;
    isDraft?: boolean;
    importable?: boolean;
    reviewReason?: string;
    reviewDetails?: string[];
  } = {},
): ReviewGroup {
  return {
    id,
    date,
    category,
    summary,
    activities,
    isDraft: options.isDraft ?? false,
    importable: options.importable ?? activities.length > 0,
    amount: options.amount,
    reviewReason: options.reviewReason,
    reviewDetails: options.reviewDetails,
  };
}

function tradeActivity(
  operation: OperationRow,
  isDraft: boolean,
  movement?: CashMovement,
): FundActivityDraft {
  const integrated =
    operation.sourceFormat === 'INTEGRATED_FUND_STATEMENT';
  const currency = operation.fundCurrency ?? 'EUR';
  const amount =
    integrated && operation.nativeCashAmount !== undefined
      ? operation.nativeCashAmount
      : operation.grossAmount;
  const unitPrice =
    integrated && operation.reportUnitPrice !== undefined
      ? operation.reportUnitPrice
      : roundPrice(operation.grossAmount / operation.quantity);
  return {
    activityType: operation.direction,
    date: operation.date,
    symbol: operation.fundIsin ?? fundSymbol(operation.fundName),
    symbolName: operation.fundName,
    fundIdentity: operationFundIdentity(operation),
    quoteCcy: currency,
    quoteMode: 'MANUAL',
    instrumentType: 'EQUITY',
    quantity: operation.quantity,
    unitPrice,
    amount,
    currency,
    fxRate: integrated ? operation.fxRate : undefined,
    fee: operation.commission || undefined,
    isValid: true,
    isDraft,
    sourceRecordId: operation.key,
    metadata: {
      operation: {
        sourceFormat: operation.sourceFormat ?? 'LEGACY_OPERATIONS',
        sourceRowNumber: operation.sourceRowNumber ?? operation.rowNumber,
        operationLabel: operation.operationLabel,
        fundName: operation.fundName,
        fundManager: operation.fundManager,
        fundIsin: operation.fundIsin,
        fundCurrency: currency,
        reportedUnitPrice: operation.reportUnitPrice,
        nativeCashAmount: operation.nativeCashAmount,
        eurCashAmount: operation.eurCashAmount,
        grossAccountAmount:
          operation.grossAccountAmount ?? operation.grossAmount,
        fxRate: operation.fxRate,
      },
      ...(movement
        ? {
            cashMatch: {
            operationDate: operation.date,
            movementDate: movement.date,
            movementRowNumber: movement.rowNumber,
            movementRecordId: movement.key,
            matchingWindowDays: 3,
            matchingMethod: 'global-minimum-date-distance',
            },
          }
        : {}),
    },
  };
}

function conversionActivity(
  operation: OperationRow,
  subtype: 'CONVERSION_IN' | 'CONVERSION_OUT',
  date: string,
  sourceGroupId: string,
  metadata: { transfer: TransferMetadata },
): FundActivityDraft {
  const currency = operation.fundCurrency ?? 'EUR';
  return {
    activityType: 'ADJUSTMENT',
    subtype,
    date,
    symbol: operation.fundIsin ?? fundSymbol(operation.fundName),
    symbolName: operation.fundName,
    fundIdentity: operationFundIdentity(operation),
    quoteCcy: currency,
    quoteMode: 'MANUAL',
    instrumentType: 'EQUITY',
    quantity: operation.quantity,
    currency,
    fee: 0,
    tax: 0,
    sourceGroupId,
    isValid: true,
    isDraft: false,
    sourceRecordId: operation.key,
    metadata,
  };
}

function isEligibleTransferOperation(operation: OperationRow): boolean {
  return (
    operation.currencyConfirmed &&
    operation.commission === 0 &&
    operation.withholding === 0
  );
}

function matchesTransferDestination(
  operation: OperationRow,
  transfer: FundTransfer,
): boolean {
  return (
    operation.kind === 'TRANSFER_IN' &&
    normalizeFund(operation.fundName) === normalizeFund(transfer.destinationFund) &&
    operation.date === transfer.date &&
    amountExact(operation.grossAmount, transfer.amount)
  );
}

function matchesTransferSource(
  operation: OperationRow,
  transfer: FundTransfer,
): boolean {
  return (
    operation.kind === 'TRANSFER_OUT' &&
    normalizeFund(operation.fundName) === normalizeFund(transfer.sourceFund) &&
    operation.date <= transfer.date &&
    daysBetween(operation.date, transfer.date) <= 7 &&
    isEligibleTransferOperation(operation)
  );
}

interface TransferMatch {
  transfer: FundTransfer;
  source: OperationRow;
  destination: OperationRow;
  sourceCandidateCount: number;
  confidence: 'high' | 'medium';
}

function assignTransferSources(
  candidates: Array<{
    transfer: FundTransfer;
    destination: OperationRow;
    sources: OperationRow[];
  }>,
): Map<string, TransferMatch> {
  const assignments = assignGlobalOneToOne(
    candidates,
    (candidate) => candidate.sources,
    (candidate) => candidate.transfer.key,
    (operation) => operation.key,
    (left, right) =>
      left.sources.length - right.sources.length ||
      left.transfer.rowNumber - right.transfer.rowNumber ||
      left.transfer.key.localeCompare(right.transfer.key),
    (left, right, candidate) =>
      daysBetween(left.date, candidate.transfer.date) -
        daysBetween(right.date, candidate.transfer.date) ||
      Math.abs(left.grossAmount - candidate.destination.grossAmount) -
        Math.abs(right.grossAmount - candidate.destination.grossAmount) ||
      left.rowNumber - right.rowNumber ||
      left.key.localeCompare(right.key),
  );
  const matches = new Map<string, TransferMatch>();
  for (const anchored of candidates) {
    const source = assignments.get(anchored.transfer.key);
    if (!source) continue;
    matches.set(anchored.transfer.key, {
      transfer: anchored.transfer,
      source,
      destination: anchored.destination,
      sourceCandidateCount: anchored.sources.length,
      confidence: anchored.sources.length === 1 ? 'high' : 'medium',
    });
  }
  return matches;
}

function matchTransfers(
  operations: OperationRow[],
  transfers: FundTransfer[],
): {
  matches: Map<string, TransferMatch>;
  diagnostics: Map<string, string>;
} {
  const transferCandidates = transfers.map((transfer) => ({
    transfer,
    sources: operations.filter((operation) => matchesTransferSource(operation, transfer)),
    destinations: operations.filter((operation) => matchesTransferDestination(operation, transfer)),
  }));
  const diagnostics = new Map<string, string>();
  const anchoredCandidates: Array<{
    transfer: FundTransfer;
    destination: OperationRow;
    sources: OperationRow[];
  }> = [];

  for (const candidate of transferCandidates) {
    const destination = candidate.destinations[0];
    if (candidate.destinations.length === 0) {
      diagnostics.set(
        candidate.transfer.key,
        'No incoming operation exactly matches the destination fund, arrival date, and reported amount.',
      );
      continue;
    }
    if (candidate.destinations.length > 1) {
      diagnostics.set(
        candidate.transfer.key,
        'The destination has multiple exact incoming operations, so the arrival leg is ambiguous.',
      );
      continue;
    }
    if (!isEligibleTransferOperation(destination!)) {
      diagnostics.set(
        candidate.transfer.key,
        'The exact destination operation has charges or unconfirmed currency and cannot be converted.',
      );
      continue;
    }
    const destinationOwners = transferCandidates.filter((other) =>
      other.destinations.some((operation) => operation.key === destination!.key),
    ).length;
    if (destinationOwners > 1) {
      diagnostics.set(
        candidate.transfer.key,
        'The same incoming operation is an exact destination candidate for multiple transfers.',
      );
      continue;
    }
    if (candidate.sources.length === 0) {
      diagnostics.set(
        candidate.transfer.key,
        'No eligible outgoing operation matches the source fund within seven days before arrival.',
      );
      continue;
    }
    anchoredCandidates.push({
      transfer: candidate.transfer,
      destination: destination!,
      sources: candidate.sources,
    });
  }
  anchoredCandidates.sort((left, right) =>
    left.transfer.rowNumber - right.transfer.rowNumber ||
    left.transfer.key.localeCompare(right.transfer.key),
  );

  const matches = assignTransferSources(anchoredCandidates);
  for (const candidate of anchoredCandidates) {
    if (!matches.has(candidate.transfer.key)) {
      diagnostics.set(
        candidate.transfer.key,
        'A global one-to-one source assignment could not be completed without reusing an operation.',
      );
    }
  }
  return { matches, diagnostics };
}

function operationMatchesCash(
  operation: OperationRow,
  movement: CashMovement,
): boolean {
  return (
    ((operation.kind === 'CASH_BUY' && movement.category === 'purchase' &&
      movement.amount < 0) ||
      (operation.kind === 'CASH_SELL' && movement.category === 'sale' &&
        movement.amount > 0)) &&
    !!movement.fundName &&
    normalizeFund(operation.fundName) === normalizeFund(movement.fundName) &&
    daysBetween(operation.date, movement.date) <= 3 &&
    amountExact(operation.grossAmount, Math.abs(movement.amount))
  );
}

function equivalentCrossFormatOperations(
  operations: OperationRow[],
): Set<string> {
  const byFingerprint = new Map<string, OperationRow[]>();
  for (const operation of operations) {
    if (!operation.canonicalFingerprint) continue;
    byFingerprint.set(operation.canonicalFingerprint, [
      ...(byFingerprint.get(operation.canonicalFingerprint) ?? []),
      operation,
    ]);
  }
  return new Set(
    [...byFingerprint.values()]
      .filter((rows) =>
        new Set(
          rows.map((row) => row.sourceFormat ?? 'LEGACY_OPERATIONS'),
        ).size > 1,
      )
      .flat()
      .map((row) => row.key),
  );
}

function cashActivity(movement: CashMovement): ActivityDraft {
  let activityType: ActivityType;
  let summary: string;
  if (movement.category === 'deposit') {
    activityType = 'DEPOSIT';
    summary = 'Cash deposit';
  } else if (movement.category === 'withdrawal') {
    activityType = 'WITHDRAWAL';
    summary = 'Cash withdrawal';
  } else if (movement.category === 'tax') {
    activityType = 'TAX';
    summary = 'Withholding tax';
  } else {
    activityType = 'FEE';
    summary = 'Custody fee or VAT';
  }
  return {
    activityType,
    date: movement.date,
    amount: Math.abs(movement.amount),
    currency: 'EUR',
    symbol: '',
    isValid: true,
    isDraft: false,
    sourceRecordId: movement.key,
    comment: summary,
  };
}

function issueGroup(issue: WorkbookIssue): ReviewGroup {
  return makeGroup(issue.key, issue.date ?? '', issue.category, issue.summary, [], {
    amount: issue.amount,
    importable: false,
    reviewReason: 'Resolve this row manually; required activity data is unavailable.',
  });
}

function repeatedKeys(rows: { key: string }[], prefix: string): Set<string> {
  const buckets = new Map<string, string[]>();
  for (const { key } of rows) {
    if (!key.startsWith(`${prefix}-`)) continue;
    const base = key.replace(/-\d+$/, '');
    buckets.set(base, [...(buckets.get(base) ?? []), key]);
  }
  return new Set([...buckets.values()].filter((keys) => keys.length > 1).flat());
}

export function mapToActivities(input: {
  operations: OperationRow[];
  cashMovements: CashMovement[];
  transfers: FundTransfer[];
  issues: WorkbookIssue[];
  parserDiagnostics?: ParserDiagnostics;
}): MappingResult {
  const { operations, cashMovements, transfers, issues } = input;
  const parserDiagnostics: ParserDiagnostics = input.parserDiagnostics ?? {
    operations: operations.length,
    transferOut: operations.filter((operation) => operation.kind === 'TRANSFER_OUT').length,
    transferIn: operations.filter((operation) => operation.kind === 'TRANSFER_IN').length,
    cashBuys: operations.filter((operation) => operation.kind === 'CASH_BUY').length,
    cashSells: operations.filter((operation) => operation.kind === 'CASH_SELL').length,
    cashMovements: cashMovements.length,
    statementTransfers: transfers.length,
    issues: issues.length,
    periodCompatibility: 'UNKNOWN',
  };
  const groups = issues.map(issueGroup);
  if (parserDiagnostics.periodCompatibility === 'DISJOINT') {
    return {
      groups,
      diagnostics: {
        parser: parserDiagnostics,
        mapper: emptyMapperDiagnostics('DISJOINT', groups.length),
      },
    };
  }
  const crossFormatDuplicates = equivalentCrossFormatOperations(operations);
  for (const operation of operations) {
    if (!crossFormatDuplicates.has(operation.key)) continue;
    groups.push(
      makeGroup(
        `cross-format-${operation.key}`,
        operation.date,
        'Cross-format duplicate operation',
        operation.fundName,
        [],
        {
          amount: operation.grossAmount,
          importable: false,
          reviewReason:
            'Equivalent canonical rows occur in legacy and integrated operations inputs; do not import overlapping reports together.',
        },
      ),
    );
  }
  const mappingOperations = operations.filter(
    (operation) => !crossFormatDuplicates.has(operation.key),
  );
  const repeatedOperations = repeatedKeys(mappingOperations, 'operation');
  const repeatedMovements = repeatedKeys(cashMovements, 'cash');
  const transferMatching = matchTransfers(mappingOperations, transfers);
  const transferMatches = transferMatching.matches;
  const convertedOperationKeys = new Set<string>();
  let blockedCrossCurrencyConversions = 0;
  let crossCurrencyConversionCandidates = 0;

  for (const transfer of transfers) {
    const candidate = transferMatches.get(transfer.key);
    if (!candidate) {
      groups.push(
        makeGroup(
          transfer.key,
          transfer.date,
          'Fund transfer',
          `${transfer.sourceFund} → ${transfer.destinationFund}`,
          [],
          {
            amount: transfer.amount,
            importable: false,
            reviewReason:
              transferMatching.diagnostics.get(transfer.key) ??
              'No complete one-to-one conversion match was found.',
          },
        ),
      );
      continue;
    }

    convertedOperationKeys.add(candidate.source.key);
    convertedOperationKeys.add(candidate.destination.key);
    const groupId = `conversion-${transfer.key}`;
    const amountDifference = roundAmount(
      candidate.destination.grossAmount - candidate.source.grossAmount,
    );
    const transferMetadata: TransferMetadata = {
      transferDate: transfer.date,
      transferRowNumber: transfer.rowNumber,
      operationFormat:
        (candidate.source.sourceFormat ?? 'LEGACY_OPERATIONS') ===
        (candidate.destination.sourceFormat ?? 'LEGACY_OPERATIONS')
          ? candidate.source.sourceFormat ?? 'LEGACY_OPERATIONS'
          : 'MIXED',
      sourceOperationDate: candidate.source.date,
      sourceOperationRowNumber: candidate.source.rowNumber,
      sourceOperationKind: candidate.source.kind,
      sourceOperationLabel: candidate.source.operationLabel,
      sourceIsin: candidate.source.fundIsin,
      sourceFundCurrency: candidate.source.fundCurrency ?? 'EUR',
      sourceNativeAmount: candidate.source.nativeCashAmount,
      sourceEurAmount: candidate.source.eurCashAmount ??
        candidate.source.grossAmount,
      destinationOperationDate: candidate.destination.date,
      destinationOperationRowNumber: candidate.destination.rowNumber,
      destinationOperationKind: candidate.destination.kind,
      destinationOperationLabel: candidate.destination.operationLabel,
      destinationIsin: candidate.destination.fundIsin,
      destinationFundCurrency: candidate.destination.fundCurrency ?? 'EUR',
      destinationNativeAmount: candidate.destination.nativeCashAmount,
      destinationEurAmount: candidate.destination.eurCashAmount ??
        candidate.destination.grossAmount,
      sourceGrossAmount: candidate.source.grossAmount,
      destinationGrossAmount: candidate.destination.grossAmount,
      amountDifference,
      sourceCandidateCount: candidate.sourceCandidateCount,
      matchingWindowDays: 7,
      matchingMethod: 'global-one-to-one',
      confidence: candidate.confidence,
    };
    const sourceCurrency = candidate.source.fundCurrency ?? 'EUR';
    const destinationCurrency =
      candidate.destination.fundCurrency ?? 'EUR';
    if (sourceCurrency !== destinationCurrency) {
      crossCurrencyConversionCandidates += 1;
      blockedCrossCurrencyConversions += 1;
      groups.push(
        makeGroup(
          groupId,
          transfer.date,
          'Cross-currency fund conversion',
          `${candidate.source.fundName} → ${candidate.destination.fundName}`,
          [],
          {
            amount: transfer.amount,
            importable: false,
            reviewReason:
              `Wealthfolio requires conversion legs to use the same quote currency; ` +
              `this transfer moves from ${sourceCurrency} to ${destinationCurrency}.`,
            reviewDetails: conversionReviewDetails(transferMetadata),
          },
        ),
      );
      continue;
    }
    const metadata = { transfer: transferMetadata };
    groups.push(
      makeGroup(
        groupId,
        transfer.date,
        'Fund conversion',
        `${candidate.source.fundName} → ${candidate.destination.fundName}`,
        [
          conversionActivity(
            candidate.source,
            'CONVERSION_OUT',
            transfer.date,
            groupId,
            metadata,
          ),
          conversionActivity(
            candidate.destination,
            'CONVERSION_IN',
            transfer.date,
            groupId,
            metadata,
          ),
        ],
        {
          amount: transfer.amount,
          reviewReason:
            'Wealthfolio posts both conversion legs on the arrival date; this does not change the original broker execution dates.',
          reviewDetails: [
            ...conversionReviewDetails(transferMetadata),
            `Amount difference: ${amountDifference.toFixed(2)} EUR (expected valuation/settlement timing difference)`,
          ],
        },
      ),
    );
  }

  const remainingOperations = mappingOperations.filter(
    (operation) => !convertedOperationKeys.has(operation.key),
  );
  const operationCandidates = new Map<string, CashMovement[]>();

  for (const operation of remainingOperations) {
    const candidates = cashMovements.filter((movement) =>
      operationMatchesCash(operation, movement),
    );
    operationCandidates.set(operation.key, candidates);
  }

  const cashTradeOperations = remainingOperations.filter(
    (operation) =>
      (operation.kind === 'CASH_BUY' || operation.kind === 'CASH_SELL') &&
      !repeatedOperations.has(operation.key),
  );
  const cashTradeMovements = cashMovements.filter(
    (movement) =>
      movement.category === 'purchase' || movement.category === 'sale',
  );
  const matchedCash = assignMinimumCostOneToOne(
    cashTradeOperations,
    cashTradeMovements,
    (operation) => operation.key,
    (operation, movement, movementRank) => {
      if (!(operationCandidates.get(operation.key) ?? []).some(
        (candidate) => candidate.key === movement.key,
      )) return undefined;
      return daysBetween(operation.date, movement.date) * 1_000_000 +
        movementRank;
    },
    (left, right) =>
      left.rowNumber - right.rowNumber ||
      left.key.localeCompare(right.key),
    (left, right) =>
      left.rowNumber - right.rowNumber ||
      left.key.localeCompare(right.key),
  );
  const pairedCashKeys = new Set([...matchedCash.values()].map(({ key }) => key));

  for (const operation of remainingOperations) {
    if (
      operation.kind === 'TRANSFER_IN' ||
      operation.kind === 'TRANSFER_OUT'
    ) {
      groups.push(
        makeGroup(
          operation.key,
          operation.date,
          'Unmatched fund transfer operation',
          operation.fundName,
          [],
          {
            amount: operation.grossAmount,
            isDraft: true,
            importable: false,
            reviewReason:
              'This transfer operation could not be paired into a complete conversion and must not be imported as a cash trade.',
          },
        ),
      );
      continue;
    }
    const repeated = repeatedOperations.has(operation.key);
    const isDraft = !matchedCash.has(operation.key) || !operation.currencyConfirmed;
    groups.push(
      makeGroup(
        operation.key,
        operation.date,
        isDraft ? `Unmatched ${operation.direction}` : operation.direction,
        operation.fundName,
        [tradeActivity(operation, isDraft, matchedCash.get(operation.key))],
        {
          amount: operation.grossAmount,
          isDraft,
          importable: !repeated,
          reviewReason: repeated
            ? 'Identical source operations have no transaction IDs; partial overlapping reports cannot be deduplicated safely.'
            : isDraft
            ? 'The operation is unmatched or the fund currency is not explicit. Verify the activity and currency.'
            : undefined,
          reviewDetails:
            operation.sourceFormat === 'INTEGRATED_FUND_STATEMENT'
              ? integratedTradeReviewDetails(operation)
              : undefined,
        },
      ),
    );
  }

  for (const movement of cashMovements) {
    if (movement.category === 'purchase' || movement.category === 'sale') {
      if (pairedCashKeys.has(movement.key)) continue;
      groups.push(
        makeGroup(
          movement.key,
          movement.date,
          'Unmatched fund cash movement',
          movement.fundName ?? 'Fund transaction',
          [],
          {
            amount: Math.abs(movement.amount),
            importable: false,
            reviewReason:
              'No unique operations row supplies this movement’s fund units and execution price.',
          },
        ),
      );
      continue;
    }

    if (repeatedMovements.has(movement.key)) {
      groups.push(makeGroup(movement.key, movement.date, 'Repeated cash movement', movement.category, [], {
        amount: Math.abs(movement.amount),
        importable: false,
        reviewReason: 'Identical cash movements lack transaction IDs; partial overlapping reports cannot be deduplicated safely.',
      }));
      continue;
    }

    const validSign =
      (movement.category === 'deposit' && movement.amount > 0) ||
      (movement.category === 'withdrawal' && movement.amount < 0) ||
      ((movement.category === 'fee' || movement.category === 'tax') &&
        movement.amount < 0);
    if (!validSign) {
      groups.push(
        makeGroup(
          movement.key,
          movement.date,
          'Review cash movement',
          movement.category,
          [],
          {
            amount: Math.abs(movement.amount),
            importable: false,
            reviewReason: 'The movement sign does not agree with its description.',
          },
        ),
      );
      continue;
    }
    groups.push(
      makeGroup(
        movement.key,
        movement.date,
        movement.category === 'deposit'
          ? 'DEPOSIT'
          : movement.category === 'withdrawal'
            ? 'WITHDRAWAL'
            : movement.category === 'fee'
              ? 'FEE'
              : 'TAX',
        movement.category === 'deposit'
          ? 'Cash deposit'
          : movement.category === 'withdrawal'
            ? 'Cash withdrawal'
            : movement.category === 'fee'
              ? 'Custody fee or VAT'
              : 'Withholding tax',
        [cashActivity(movement)],
        { amount: Math.abs(movement.amount) },
      ),
    );
  }

  const taxOperationCandidates = new Map<string, CashMovement[]>();
  const taxMovementCandidates = new Map<string, OperationRow[]>();
  for (const operation of mappingOperations) {
    if (operation.kind !== 'CASH_SELL' || operation.withholding <= 0) continue;
    const candidates = cashMovements.filter(
      (movement) =>
        movement.category === 'tax' &&
        !repeatedMovements.has(movement.key) &&
        !!movement.fundName &&
        normalizeFund(movement.fundName) === normalizeFund(operation.fundName) &&
        daysBetween(operation.date, movement.date) <= 3 &&
        amountClose(operation.withholding, Math.abs(movement.amount)),
    );
    taxOperationCandidates.set(operation.key, candidates);
    for (const movement of candidates) {
      const previous = taxMovementCandidates.get(movement.key) ?? [];
      previous.push(operation);
      taxMovementCandidates.set(movement.key, previous);
    }
  }

  for (const operation of mappingOperations) {
    if (operation.kind !== 'CASH_SELL' || operation.withholding <= 0) continue;
    const candidates = taxOperationCandidates.get(operation.key) ?? [];
    const uniquelyMatched =
      candidates.length === 1 &&
      taxMovementCandidates.get(candidates[0]!.key)?.length === 1;
    if (!uniquelyMatched) {
      groups.push(
        makeGroup(
          `${operation.key}-withholding`,
          operation.date,
          'TAX',
          'Fund withholding tax',
          [],
          {
            amount: operation.withholding,
            importable: false,
            reviewReason: 'No uniquely matched cash withholding; review before adding tax manually.',
          },
        ),
      );
    }
  }

  const sortedGroups = groups.sort((left, right) =>
    left.date.localeCompare(right.date) ||
    left.id.localeCompare(right.id),
  );
  const readyGroups = sortedGroups.filter(
    (group) => group.importable && !group.isDraft,
  ).length;
  const matchedConversionActivities = sortedGroups
    .filter((group) => group.category === 'Fund conversion')
    .flatMap((group) => group.activities);

  return {
    groups: sortedGroups,
    diagnostics: {
      parser: parserDiagnostics,
      mapper: {
        conversionMatches: transferMatches.size,
        conversionActivities: matchedConversionActivities.length,
        unmatchedTransferOperations: sortedGroups.filter(
          (group) => group.category === 'Unmatched fund transfer operation',
        ).length,
        matchedCashTrades: matchedCash.size,
        unmatchedCashTrades: sortedGroups.filter(
          (group) =>
            group.category === 'Unmatched BUY' ||
            group.category === 'Unmatched SELL',
        ).length,
        unmatchedCashMovements: sortedGroups.filter(
          (group) => group.category === 'Unmatched fund cash movement',
        ).length,
        readyGroups,
        draftGroups: sortedGroups.filter((group) => group.isDraft).length,
        reviewGroups: sortedGroups.length - readyGroups,
        activities: sortedGroups.reduce(
          (count, group) => count + group.activities.length,
          0,
        ),
        isinBackedOperations: operations.filter(
          (operation) =>
            !!operation.fundIsin && isValidIsin(operation.fundIsin),
        ).length,
        missingIsinOperations:
          (parserDiagnostics.operationsSourceFormat ??
            'LEGACY_OPERATIONS') === 'INTEGRATED_FUND_STATEMENT'
            ? operations.filter(
                (operation) => !operation.fundIsin,
              ).length
            : 0,
        crossCurrencyConversionCandidates,
        blockedCrossCurrencyConversions,
        periodCompatibility:
          parserDiagnostics.periodCompatibility ?? 'UNKNOWN',
      },
    },
  };
}

function conversionReviewDetails(metadata: TransferMetadata): string[] {
  return [
    `Arrival / Wealthfolio date: ${metadata.transferDate}`,
    `Same quote currency: ${
      metadata.sourceFundCurrency === metadata.destinationFundCurrency
        ? `yes (${metadata.sourceFundCurrency})`
        : `no (${metadata.sourceFundCurrency} → ${metadata.destinationFundCurrency})`
    }`,
    `Source operation: ${metadata.sourceOperationKind} (${metadata.sourceOperationLabel}), ${metadata.sourceOperationDate}, ISIN ${metadata.sourceIsin ?? 'not reported'}, ${metadata.sourceFundCurrency}, native ${metadata.sourceNativeAmount?.toFixed(2) ?? 'not reported'}, EUR ${metadata.sourceEurAmount.toFixed(2)}`,
    `Destination operation: ${metadata.destinationOperationKind} (${metadata.destinationOperationLabel}), ${metadata.destinationOperationDate}, ISIN ${metadata.destinationIsin ?? 'not reported'}, ${metadata.destinationFundCurrency}, native ${metadata.destinationNativeAmount?.toFixed(2) ?? 'not reported'}, EUR ${metadata.destinationEurAmount.toFixed(2)}`,
    `Operation format: ${metadata.operationFormat}; transfer row ${metadata.transferRowNumber}; matching window: 7 days; confidence: ${metadata.confidence}; source candidates: ${metadata.sourceCandidateCount}`,
  ];
}

function integratedTradeReviewDetails(operation: OperationRow): string[] {
  const details = [
    `Reported NAV: ${operation.reportUnitPrice} ${operation.fundCurrency}`,
    `Native amount: ${operation.nativeCashAmount} ${operation.fundCurrency}`,
    `EUR amount: ${operation.eurCashAmount} EUR`,
    `Source: ${operation.sourceFormat}, row ${operation.sourceRowNumber ?? operation.rowNumber}, concept "${operation.operationLabel}"`,
  ];
  if (operation.fundCurrency !== 'EUR') {
    details.push(
      `Implied FX: ${operation.fxRate} EUR per ${operation.fundCurrency}`,
    );
  }
  return details;
}

function emptyMapperDiagnostics(
  periodCompatibility: ParserDiagnostics['periodCompatibility'],
  reviewGroups: number,
): MappingDiagnostics['mapper'] {
  return {
    conversionMatches: 0,
    conversionActivities: 0,
    unmatchedTransferOperations: 0,
    matchedCashTrades: 0,
    unmatchedCashTrades: 0,
    unmatchedCashMovements: 0,
    readyGroups: 0,
    draftGroups: 0,
    reviewGroups,
    activities: 0,
    isinBackedOperations: 0,
    missingIsinOperations: 0,
    crossCurrencyConversionCandidates: 0,
    blockedCrossCurrencyConversions: 0,
    periodCompatibility,
  };
}

export function describeActivityGroup(group: ReviewGroup): string {
  if (group.activities.length === 2) {
    const [out, incoming] = group.activities;
    return `${activityTypeLabel(out!.activityType)} ${out!.symbolName} / ${activityTypeLabel(incoming!.activityType)} ${incoming!.symbolName}`;
  }
  return group.summary;
}
