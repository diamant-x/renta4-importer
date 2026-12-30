import type { ActivityImport, ActivityType } from '@wealthfolio/addon-sdk';

export type ActivityDraft = Omit<ActivityImport, 'accountId'>;

export interface ReviewGroup {
  id: string;
  date: string;
  category: string;
  summary: string;
  amount?: number;
  isDraft: boolean;
  importable: boolean;
  reviewReason?: string;
  reviewDetails?: string[];
  activities: ActivityDraft[];
}

export interface MappingResult {
  groups: ReviewGroup[];
  diagnostics: MappingDiagnostics;
}

export type OperationsSourceFormat =
  | 'LEGACY_OPERATIONS'
  | 'INTEGRATED_FUND_STATEMENT';

export interface DateRange {
  from: string;
  to: string;
}

export type PeriodCompatibility =
  | 'SAME_PERIOD'
  | 'PARTIAL_OVERLAP'
  | 'DISJOINT'
  | 'UNKNOWN';

export interface FundIdentity {
  key: string;
  fundName: string;
  fundManager?: string;
  fundIsin?: string;
  fundCurrency: string;
  sourceFormat: OperationsSourceFormat;
}

export interface ParserDiagnostics {
  operations: number;
  transferOut: number;
  transferIn: number;
  cashBuys: number;
  cashSells: number;
  cashMovements: number;
  statementTransfers: number;
  issues: number;
  operationsSourceFormat?: OperationsSourceFormat;
  operationsDateRange?: DateRange;
  cashStatementDateRange?: DateRange;
  statementTransfersDateRange?: DateRange;
  statementDateRange?: DateRange;
  periodCompatibility?: PeriodCompatibility;
  detectedManagers?: string[];
  fundIdentities?: FundIdentity[];
  fundIdentityCount?: number;
  isinCount?: number;
  validIsinCount?: number;
  missingIsinCount?: number;
  invalidIsinCount?: number;
  valuationsIgnored?: number;
  nativeCurrencies?: string[];
  nonEurOperations?: number;
  mergedFiles?: number;
  duplicateRowsSkipped?: number;
}

export interface MapperDiagnostics {
  conversionMatches: number;
  conversionActivities: number;
  unmatchedTransferOperations: number;
  matchedCashTrades: number;
  unmatchedCashTrades: number;
  unmatchedCashMovements: number;
  readyGroups: number;
  draftGroups: number;
  reviewGroups: number;
  activities: number;
  isinBackedOperations?: number;
  missingIsinOperations?: number;
  crossCurrencyConversionCandidates?: number;
  blockedCrossCurrencyConversions?: number;
  periodCompatibility?: PeriodCompatibility;
  exactAliasCashMatches?: number;
  fuzzyAliasCashMatches?: number;
  ambiguousCashMatches?: number;
  boundaryTransferReviews?: number;
  cashMatchDiagnostics?: CashMatchDiagnostic[];
}

export interface CashMatchCandidateDiagnostic {
  movementKey: string;
  movementRowNumber: number;
  movementDate: string;
  movementName: string;
  movementAlias: string;
  movementCategory: CashMovement['category'];
  movementAmount: number;
  signMatches: boolean;
  amountMatches: boolean;
  dateMatches: boolean;
  dateDistanceDays: number;
  nameExact: boolean;
  nameScore: number;
  constrained: boolean;
}

export interface CashMatchDiagnostic {
  operationKey: string;
  operationRowNumber: number;
  operationDate: string;
  operationName: string;
  operationAlias: string;
  operationKind: OperationKind;
  operationAmount: number;
  operationCurrency: string;
  currencyConfirmed: boolean;
  matchedMovementKey?: string;
  matchingMethod?: CashMatchMethod;
  matchingScore?: number;
  candidates: CashMatchCandidateDiagnostic[];
}

export interface MappingDiagnostics {
  parser: ParserDiagnostics;
  mapper: MapperDiagnostics;
}

export interface OperationRow {
  key: string;
  date: string;
  fundName: string;
  fundManager?: string;
  fundIsin?: string;
  fundCurrency?: string;
  sourceFormat?: OperationsSourceFormat;
  fundIdentityKey?: string;
  currencyConfirmed: boolean;
  direction: 'BUY' | 'SELL';
  kind: OperationKind;
  operationLabel: string;
  quantity: number;
  reportUnitPrice?: number;
  currencyGrossAmount: number;
  grossAmount: number;
  grossAccountAmount?: number;
  nativeCashAmount?: number;
  eurCashAmount?: number;
  fxRate?: number;
  netAmount?: number;
  commission: number;
  withholding: number;
  rowNumber: number;
  sourceRowNumber?: number;
  canonicalFingerprint?: string;
  /** Set when a foreign-currency operation is recorded in EUR. */
  originalCurrency?: {
    currency: string;
    amount: number;
    unitPrice?: number;
    fxRate?: number;
  };
}

export type OperationKind =
  | 'CASH_BUY'
  | 'CASH_SELL'
  | 'TRANSFER_IN'
  | 'TRANSFER_OUT';

export interface CashMovement {
  key: string;
  date: string;
  category: 'deposit' | 'withdrawal' | 'purchase' | 'sale' | 'fee' | 'tax';
  fundName?: string;
  amount: number;
  rowNumber: number;
}

export interface FundTransfer {
  key: string;
  date: string;
  destinationFund: string;
  sourceFund: string;
  amount: number;
  rowNumber: number;
}

export interface WorkbookIssue {
  key: string;
  date?: string;
  category: string;
  summary: string;
  amount?: number;
}

export interface ParsedWorkbooks {
  operations: OperationRow[];
  cashMovements: CashMovement[];
  transfers: FundTransfer[];
  issues: WorkbookIssue[];
  parserDiagnostics?: ParserDiagnostics;
}

export interface TransferMetadata {
  transferDate: string;
  transferRowNumber: number;
  operationFormat: OperationsSourceFormat | 'MIXED';
  sourceOperationDate: string;
  sourceOperationRowNumber: number;
  sourceOperationKind: OperationKind;
  sourceOperationLabel: string;
  sourceIsin?: string;
  sourceFundCurrency: string;
  sourceNativeAmount?: number;
  sourceEurAmount: number;
  destinationOperationDate: string;
  destinationOperationRowNumber: number;
  destinationOperationKind: OperationKind;
  destinationOperationLabel: string;
  destinationIsin?: string;
  destinationFundCurrency: string;
  destinationNativeAmount?: number;
  destinationEurAmount: number;
  sourceGrossAmount: number;
  destinationGrossAmount: number;
  amountDifference: number;
  sourceCandidateCount: number;
  matchingWindowDays: number;
  matchingMethod: 'global-one-to-one';
  confidence: 'high' | 'medium';
}

export type CashMatchMethod =
  | 'exact-alias'
  | 'unique-constrained-fuzzy';

export interface CashMatchMetadata {
  operationDate: string;
  movementDate: string;
  movementRowNumber: number;
  movementRecordId: string;
  matchingWindowDays: 3;
  matchingMethod: CashMatchMethod;
  confidence: 'high' | 'medium';
  nameScore: number;
  scoreMargin?: number;
  dateDistanceDays: number;
  candidateCount: number;
  eurAmount: number;
  operationAlias: string;
  movementAlias: string;
}

export function activityTypeLabel(type: ActivityType): string {
  return type.replaceAll('_', ' ');
}
