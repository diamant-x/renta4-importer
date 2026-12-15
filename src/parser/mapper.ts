import type { ActivityType } from '@wealthfolio/addon-sdk';
import type {
  ActivityDraft,
  CashMovement,
  FundTransfer,
  MappingResult,
  OperationRow,
  ReviewGroup,
  WorkbookIssue,
} from './types';
import { activityTypeLabel } from './types';

const normalize = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

const roundPrice = (value: number) => Math.round(value * 1e10) / 1e10;
const amountClose = (left: number, right: number) => Math.abs(left - right) <= 0.02;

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
  };
}

function tradeActivity(operation: OperationRow, isDraft: boolean): ActivityDraft {
  return {
    activityType: operation.direction,
    date: operation.date,
    symbol: fundSymbol(operation.fundName),
    symbolName: operation.fundName,
    quoteCcy: 'EUR',
    quoteMode: 'MANUAL',
    instrumentType: 'EQUITY',
    quantity: operation.quantity,
    unitPrice: roundPrice(operation.grossAmount / operation.quantity),
    amount: operation.grossAmount,
    currency: 'EUR',
    fee: operation.commission || undefined,
    isValid: true,
    isDraft,
    sourceRecordId: operation.key,
  };
}

function conversionActivity(
  operation: OperationRow,
  subtype: 'CONVERSION_IN' | 'CONVERSION_OUT',
  date: string,
  sourceGroupId: string,
): ActivityDraft {
  return {
    activityType: 'ADJUSTMENT',
    subtype,
    date,
    symbol: fundSymbol(operation.fundName),
    symbolName: operation.fundName,
    quoteCcy: 'EUR',
    quoteMode: 'MANUAL',
    instrumentType: 'EQUITY',
    quantity: operation.quantity,
    currency: 'EUR',
    sourceGroupId,
    isValid: true,
    isDraft: false,
    sourceRecordId: operation.key,
  };
}

function matchesOperationToTransfer(
  operation: OperationRow,
  transfer: FundTransfer,
  fundName: string,
  direction: 'BUY' | 'SELL',
): boolean {
  return (
    operation.direction === direction &&
    normalize(operation.operationLabel).startsWith(
      direction === 'BUY' ? 't. entrada' : 't. salida',
    ) &&
    normalize(operation.fundName) === normalize(fundName) &&
    (direction === 'SELL'
      ? operation.date <= transfer.date && daysBetween(operation.date, transfer.date) <= 7
      : operation.date === transfer.date) &&
    amountClose(operation.grossAmount, transfer.amount)
  );
}

function matchTransfers(
  operations: OperationRow[],
  transfers: FundTransfer[],
): {
  matches: Map<string, { transfer: FundTransfer; source: OperationRow; destination: OperationRow }>;
  referencedOperationKeys: Set<string>;
} {
  const transferCandidates = transfers.map((transfer) => ({
    transfer,
    sources: operations.filter((operation) =>
      matchesOperationToTransfer(operation, transfer, transfer.sourceFund, 'SELL'),
    ),
    destinations: operations.filter((operation) =>
      matchesOperationToTransfer(operation, transfer, transfer.destinationFund, 'BUY'),
    ),
  }));
  const matches = new Map<
    string,
    { transfer: FundTransfer; source: OperationRow; destination: OperationRow }
  >();
  const referencedOperationKeys = new Set<string>();

  for (const candidate of transferCandidates) {
    for (const operation of [...candidate.sources, ...candidate.destinations]) {
      referencedOperationKeys.add(operation.key);
    }
    const source = candidate.sources[0];
    const destination = candidate.destinations[0];
    const sourceOwners = transferCandidates.filter((entry) =>
      entry.sources.some((operation) => operation.key === source?.key),
    ).length;
    const destinationOwners = transferCandidates.filter((entry) =>
      entry.destinations.some((operation) => operation.key === destination?.key),
    ).length;
    if (
      candidate.sources.length === 1 &&
      candidate.destinations.length === 1 &&
      sourceOwners === 1 &&
      destinationOwners === 1
    ) {
      matches.set(candidate.transfer.key, {
        transfer: candidate.transfer,
        source,
        destination,
      });
    }
  }
  return { matches, referencedOperationKeys };
}

function operationMatchesCash(
  operation: OperationRow,
  movement: CashMovement,
): boolean {
  const label = normalize(operation.operationLabel);
  const hasExplicitTradeLabel =
    label.startsWith('suscripcion') || label.startsWith('reembolso');
  const hasTransferLabel =
    (operation.direction === 'BUY' && label.startsWith('t. entrada')) ||
    (operation.direction === 'SELL' && label.startsWith('t. salida'));
  const hasNoCharges = operation.commission === 0 && operation.withholding === 0;
  return (
    (hasExplicitTradeLabel || (hasTransferLabel && hasNoCharges)) &&
    ((operation.direction === 'BUY' && movement.category === 'purchase' &&
      movement.amount < 0) ||
      (operation.direction === 'SELL' && movement.category === 'sale' &&
        movement.amount > 0)) &&
    !!movement.fundName &&
    normalize(operation.fundName) === normalize(movement.fundName) &&
    daysBetween(operation.date, movement.date) <= 3 &&
    amountClose(operation.grossAmount, Math.abs(movement.amount))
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
}): MappingResult {
  const { operations, cashMovements, transfers, issues } = input;
  const groups = issues.map(issueGroup);
  const repeatedOperations = repeatedKeys(operations, 'operation');
  const repeatedMovements = repeatedKeys(cashMovements, 'cash');
  const repeatedTransfers = repeatedKeys(transfers, 'transfer');
  const transferEligible = (operation: OperationRow) =>
    !cashMovements.some((movement) => operationMatchesCash(operation, movement)) &&
    operation.commission === 0 && operation.withholding === 0 &&
    operation.currencyConfirmed && !repeatedOperations.has(operation.key);
  const transferMatches = matchTransfers(operations, transfers);
  const convertedOperationKeys = new Set<string>();

  for (const transfer of transfers) {
    const candidate = transferMatches.matches.get(transfer.key);
    const match = candidate && !repeatedTransfers.has(transfer.key) &&
      transferEligible(candidate.source) && transferEligible(candidate.destination)
      ? candidate : undefined;
    if (!match) {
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
              'No unique source and destination operation pair was found. Transfer quantities are not reported.',
          },
        ),
      );
      continue;
    }

    convertedOperationKeys.add(match.source.key);
    convertedOperationKeys.add(match.destination.key);
    const groupId = `conversion-${transfer.key}`;
    groups.push(
      makeGroup(
        groupId,
        transfer.date,
        'Fund conversion',
        `${match.source.fundName} → ${match.destination.fundName}`,
        [
          conversionActivity(match.source, 'CONVERSION_OUT', transfer.date, groupId),
          conversionActivity(match.destination, 'CONVERSION_IN', transfer.date, groupId),
        ],
        {
          amount: transfer.amount,
          reviewReason: `Conversion uses the transfer completion date for both legs; the source operation date is ${match.source.date}.`,
        },
      ),
    );
  }

  const remainingOperations = operations.filter(
    (operation) => !convertedOperationKeys.has(operation.key),
  );
  const operationCandidates = new Map<string, CashMovement[]>();
  const cashCandidates = new Map<string, OperationRow[]>();

  for (const operation of remainingOperations) {
    const candidates = cashMovements.filter((movement) =>
      operationMatchesCash(operation, movement),
    );
    operationCandidates.set(operation.key, candidates);
    for (const movement of candidates) {
      const previous = cashCandidates.get(movement.key) ?? [];
      previous.push(operation);
      cashCandidates.set(movement.key, previous);
    }
  }

  const matchedCash = new Map<string, CashMovement>();
  for (const operation of remainingOperations) {
    const candidates = operationCandidates.get(operation.key) ?? [];
    if (
      candidates.length === 1 &&
      cashCandidates.get(candidates[0]!.key)?.length === 1
    ) {
      matchedCash.set(operation.key, candidates[0]!);
    }
  }
  const pairedCashKeys = new Set([...matchedCash.values()].map(({ key }) => key));

  for (const operation of remainingOperations) {
    const repeated = repeatedOperations.has(operation.key);
    const isReconciled = matchedCash.has(operation.key);
    const isUnresolvedTransferLeg =
      transferMatches.referencedOperationKeys.has(operation.key);
    const isDraft =
      isUnresolvedTransferLeg || !isReconciled || !operation.currencyConfirmed;
    const reviewReason = repeated
      ? 'Identical source operations have no transaction IDs; partial overlapping reports cannot be deduplicated safely.'
      : isUnresolvedTransferLeg
        ? 'This operation is associated with an incomplete or ambiguous fund transfer. Resolve the transfer before importing either leg.'
      : [
          !isReconciled
            ? 'Complete operation data is available, but no unique matching cash movement was found in the statement. Verify the reconciliation before importing.'
            : undefined,
          !operation.currencyConfirmed
            ? 'The operations workbook does not explicitly identify the fund currency as EUR. Verify the currency before importing.'
            : undefined,
        ].filter(Boolean).join(' ');
    groups.push(
      makeGroup(
        operation.key,
        operation.date,
        isUnresolvedTransferLeg
          ? `Unresolved fund transfer ${operation.direction}`
          : isDraft
          ? !operation.currencyConfirmed
            ? `${operation.direction} currency review`
            : `Unreconciled ${operation.direction}`
          : operation.direction,
        operation.fundName,
        [tradeActivity(operation, isDraft)],
        {
          amount: operation.grossAmount,
          isDraft,
          importable: !repeated && !isUnresolvedTransferLeg,
          reviewReason: reviewReason || undefined,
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

  for (const operation of operations) {
    if (
      operation.withholding > 0 &&
      !cashMovements.some(
        (movement) =>
          movement.category === 'tax' &&
          !!movement.fundName &&
          normalize(movement.fundName) === normalize(operation.fundName) &&
          daysBetween(operation.date, movement.date) <= 3 &&
          amountClose(operation.withholding, Math.abs(movement.amount)),
      )
    ) {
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

  return { groups: groups.sort((left, right) => left.date.localeCompare(right.date)) };
}

export function describeActivityGroup(group: ReviewGroup): string {
  if (group.activities.length === 2) {
    const [out, incoming] = group.activities;
    return `${activityTypeLabel(out!.activityType)} ${out!.symbolName} / ${activityTypeLabel(incoming!.activityType)} ${incoming!.symbolName}`;
  }
  return group.summary;
}
