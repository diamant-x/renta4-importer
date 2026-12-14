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
  operationLabel: string;
  quantity: number;
  grossAmount: number;
  commission: number;
  withholding: number;
  rowNumber: number;
}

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

export function activityTypeLabel(type: ActivityType): string {
  return type.replaceAll('_', ' ');
}
