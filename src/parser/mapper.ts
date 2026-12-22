import type { ActivityType } from '@wealthfolio/addon-sdk';
import type {
  ActivityDraft,
  CashMovement,
  FundTransfer,
  MappingResult,
  OperationRow,
  ReviewGroup,
  TransferMetadata,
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
const normalizeFund = (value: string) =>
  normalize(value).replace(/\s*\(eur\)\s*$/, '');

const roundPrice = (value: number) => Math.round(value * 1e10) / 1e10;
const roundAmount = (value: number) => Math.round(value * 100) / 100;
const amountClose = (left: number, right: number) => Math.abs(left - right) <= 0.02;
const amountExact = (left: number, right: number) =>
  Math.abs(left - right) <= 0.000001;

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
  metadata: { transfer: TransferMetadata },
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

interface FlowEdge {
  to: number;
  reverse: number;
  capacity: number;
  cost: number;
}

function pushMinHeap(
  heap: Array<{ distance: number; node: number }>,
  item: { distance: number; node: number },
): void {
  heap.push(item);
  let index = heap.length - 1;
  while (index > 0) {
    const parent = Math.floor((index - 1) / 2);
    const current = heap[index]!;
    const parentItem = heap[parent]!;
    if (
      parentItem.distance < current.distance ||
      (parentItem.distance === current.distance && parentItem.node <= current.node)
    ) {
      break;
    }
    heap[parent] = current;
    heap[index] = parentItem;
    index = parent;
  }
}

function popMinHeap(
  heap: Array<{ distance: number; node: number }>,
): { distance: number; node: number } | undefined {
  const first = heap[0];
  const last = heap.pop();
  if (!first || !last) return undefined;
  if (heap.length > 0) {
    heap[0] = last;
    let index = 0;
    while (true) {
      const left = index * 2 + 1;
      const right = left + 1;
      let smallest = index;
      for (const child of [left, right]) {
        if (child >= heap.length) continue;
        const childItem = heap[child]!;
        const smallestItem = heap[smallest]!;
        if (
          childItem.distance < smallestItem.distance ||
          (childItem.distance === smallestItem.distance &&
            childItem.node < smallestItem.node)
        ) {
          smallest = child;
        }
      }
      if (smallest === index) break;
      [heap[index], heap[smallest]] = [heap[smallest]!, heap[index]!];
      index = smallest;
    }
  }
  return first;
}

function addFlowEdge(
  graph: FlowEdge[][],
  from: number,
  to: number,
  capacity: number,
  cost: number,
): FlowEdge {
  const forward: FlowEdge = {
    to,
    reverse: graph[to]!.length,
    capacity,
    cost,
  };
  const reverse: FlowEdge = {
    to: from,
    reverse: graph[from]!.length,
    capacity: 0,
    cost: -cost,
  };
  graph[from]!.push(forward);
  graph[to]!.push(reverse);
  return forward;
}

function assignTransferSources(
  candidates: Array<{
    transfer: FundTransfer;
    destination: OperationRow;
    sources: OperationRow[];
  }>,
): Map<string, TransferMatch> {
  const usableSourceKeys = [
    ...new Map(
      candidates
        .flatMap(({ sources }) => sources)
        .map((operation) => [operation.key, operation]),
    ).values(),
  ].sort((left, right) =>
    left.rowNumber - right.rowNumber || left.key.localeCompare(right.key),
  );
  if (candidates.length === 0 || usableSourceKeys.length === 0) return new Map();

  const transferOffset = 1;
  const operationOffset = transferOffset + candidates.length;
  const sink = operationOffset + usableSourceKeys.length;
  const graph: FlowEdge[][] = Array.from({ length: sink + 1 }, () => []);
  const operationNodes = new Map(
    usableSourceKeys.map((operation, index) => [
      operation.key,
      operationOffset + index,
    ]),
  );
  const candidateEdges: Array<{
    transferIndex: number;
    operation: OperationRow;
    edge: FlowEdge;
  }> = [];

  candidates.forEach((candidate, transferIndex) => {
    const transferNode = transferOffset + transferIndex;
    addFlowEdge(graph, 0, transferNode, 1, 0);
    [...candidate.sources]
      .sort((left, right) => {
        const dateDifference =
          daysBetween(left.date, candidate.transfer.date) -
          daysBetween(right.date, candidate.transfer.date);
        return (
          dateDifference ||
          Math.abs(left.grossAmount - candidate.destination.grossAmount) -
            Math.abs(right.grossAmount - candidate.destination.grossAmount) ||
          left.rowNumber - right.rowNumber ||
          left.key.localeCompare(right.key)
        );
      })
      .forEach((operation, rank) => {
        const edge = addFlowEdge(
          graph,
          transferNode,
          operationNodes.get(operation.key)!,
          1,
          (rank + 1) * 1_000_000 + operation.rowNumber,
        );
        candidateEdges.push({ transferIndex, operation, edge });
      });
  });
  usableSourceKeys.forEach((operation) => {
    addFlowEdge(graph, operationNodes.get(operation.key)!, sink, 1, 0);
  });

  let flow = 0;
  const potentials = Array(graph.length).fill(0);
  while (flow < candidates.length) {
    const distances = Array(graph.length).fill(Number.POSITIVE_INFINITY);
    const previousNode = Array<number>(graph.length).fill(-1);
    const previousEdge = Array<number>(graph.length).fill(-1);
    const queue: Array<{ distance: number; node: number }> = [];
    distances[0] = 0;
    pushMinHeap(queue, { distance: 0, node: 0 });

    let current = popMinHeap(queue);
    while (current) {
      if (current.distance !== distances[current.node]) {
        current = popMinHeap(queue);
        continue;
      }
      const from = current.node;
      graph[from]!.forEach((edge, edgeIndex) => {
        if (edge.capacity === 0) return;
        const distance =
          distances[from] + edge.cost + potentials[from] - potentials[edge.to];
        if (distance < distances[edge.to]) {
          distances[edge.to] = distance;
          previousNode[edge.to] = from;
          previousEdge[edge.to] = edgeIndex;
          pushMinHeap(queue, { distance, node: edge.to });
        }
      });
      current = popMinHeap(queue);
    }
    if (!Number.isFinite(distances[sink])) break;

    for (let node = 0; node < graph.length; node += 1) {
      if (Number.isFinite(distances[node])) {
        potentials[node] += distances[node];
      }
    }
    let node = sink;
    while (node !== 0) {
      const from = previousNode[node]!;
      const edge = graph[from]![previousEdge[node]!]!;
      edge.capacity -= 1;
      graph[node]![edge.reverse]!.capacity += 1;
      node = from;
    }
    flow += 1;
  }

  const matches = new Map<string, TransferMatch>();
  for (const candidate of candidateEdges) {
    if (candidate.edge.capacity !== 0) continue;
    const anchored = candidates[candidate.transferIndex]!;
    matches.set(anchored.transfer.key, {
      transfer: anchored.transfer,
      source: candidate.operation,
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
  const transferMatching = matchTransfers(operations, transfers);
  const transferMatches = transferMatching.matches;
  const convertedOperationKeys = new Set<string>();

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
      sourceOperationDate: candidate.source.date,
      sourceOperationRowNumber: candidate.source.rowNumber,
      sourceOperationKind: candidate.source.kind,
      sourceOperationLabel: candidate.source.operationLabel,
      destinationOperationDate: candidate.destination.date,
      destinationOperationRowNumber: candidate.destination.rowNumber,
      destinationOperationKind: candidate.destination.kind,
      destinationOperationLabel: candidate.destination.operationLabel,
      sourceGrossAmount: candidate.source.grossAmount,
      destinationGrossAmount: candidate.destination.grossAmount,
      amountDifference,
      sourceCandidateCount: candidate.sourceCandidateCount,
      matchingWindowDays: 7,
      matchingMethod: 'global-one-to-one',
      confidence: candidate.confidence,
    };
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
            `Arrival / Wealthfolio date: ${transfer.date}`,
            `Source operation: ${candidate.source.kind} (${candidate.source.operationLabel}), ${candidate.source.date}, row ${candidate.source.rowNumber}, ${candidate.source.quantity} units, ${candidate.source.grossAmount.toFixed(2)} EUR`,
            `Destination operation: ${candidate.destination.kind} (${candidate.destination.operationLabel}), ${candidate.destination.date}, row ${candidate.destination.rowNumber}, ${candidate.destination.quantity} units, ${candidate.destination.grossAmount.toFixed(2)} EUR`,
            `Amount difference: ${amountDifference.toFixed(2)} EUR (expected valuation/settlement timing difference)`,
            `Transfer row: ${transfer.rowNumber}; matching window: 7 days; confidence: ${candidate.confidence}; source candidates: ${candidate.sourceCandidateCount}`,
          ],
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
        [tradeActivity(operation, isDraft)],
        {
          amount: operation.grossAmount,
          isDraft,
          importable: !repeated,
          reviewReason: repeated
            ? 'Identical source operations have no transaction IDs; partial overlapping reports cannot be deduplicated safely.'
            : isDraft
            ? 'The operation is unmatched or the fund currency is not explicit. Verify the activity and currency.'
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
  for (const operation of operations) {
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

  for (const operation of operations) {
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

  return { groups: groups.sort((left, right) => left.date.localeCompare(right.date)) };
}

export function describeActivityGroup(group: ReviewGroup): string {
  if (group.activities.length === 2) {
    const [out, incoming] = group.activities;
    return `${activityTypeLabel(out!.activityType)} ${out!.symbolName} / ${activityTypeLabel(incoming!.activityType)} ${incoming!.symbolName}`;
  }
  return group.summary;
}
