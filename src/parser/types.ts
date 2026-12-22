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
}

export interface OperationRow {
  key: string;
  date: string;
  fundName: string;
  currencyConfirmed: boolean;
  direction: 'BUY' | 'SELL';
  kind: OperationKind;
  operationLabel: string;
  quantity: number;
  currencyGrossAmount: number;
  grossAmount: number;
  netAmount?: number;
  commission: number;
  withholding: number;
  rowNumber: number;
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

export interface TransferMetadata {
  transferDate: string;
  transferRowNumber: number;
  sourceOperationDate: string;
  sourceOperationRowNumber: number;
  sourceOperationKind: OperationKind;
  sourceOperationLabel: string;
  destinationOperationDate: string;
  destinationOperationRowNumber: number;
  destinationOperationKind: OperationKind;
  destinationOperationLabel: string;
  sourceGrossAmount: number;
  destinationGrossAmount: number;
  amountDifference: number;
  sourceCandidateCount: number;
  matchingWindowDays: number;
  matchingMethod: 'global-one-to-one';
  confidence: 'high' | 'medium';
}

export function activityTypeLabel(type: ActivityType): string {
  return type.replaceAll('_', ' ');
}
