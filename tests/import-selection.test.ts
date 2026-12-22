import type { ActivityImport } from '@wealthfolio/addon-sdk';
import { expect, it } from 'vitest';
import {
  mergeValidatedActivity,
  selectValidatedActivities,
} from '../src/import-selection';

it('never sends only one conversion leg when the other is duplicate or invalid', () => {
  const common = {
    accountId: 'example',
    activityType: 'ADJUSTMENT',
    sourceGroupId: 'switch-example',
    date: '2026-01-02',
    currency: 'EUR',
    fee: 0,
    tax: 0,
    isValid: true,
    isDraft: false,
  } satisfies ActivityImport;
  const out: ActivityImport = { ...common, subtype: 'CONVERSION_OUT' };
  const incoming: ActivityImport = { ...common, subtype: 'CONVERSION_IN' };
  expect(selectValidatedActivities([out, incoming])).toHaveLength(2);
  expect(selectValidatedActivities([out, { ...incoming, duplicateOfId: 'existing' }])).toHaveLength(0);
  expect(selectValidatedActivities([out, { ...incoming, isValid: false }])).toHaveLength(0);
  expect(selectValidatedActivities([out])).toHaveLength(0);
  expect(selectValidatedActivities([out, { ...incoming, date: '2026-01-03' }])).toHaveLength(0);
  expect(selectValidatedActivities([out, { ...incoming, accountId: 'other' }])).toHaveLength(0);
  expect(selectValidatedActivities([out, { ...incoming, currency: 'USD' }])).toHaveLength(0);
  expect(selectValidatedActivities([out, { ...incoming, fee: 1 }])).toHaveLength(0);
  expect(selectValidatedActivities([out, { ...incoming, tax: 1 }])).toHaveLength(0);
  expect(selectValidatedActivities([out, { ...incoming, amount: 1 }])).toHaveLength(0);
});

it('preserves broker metadata while applying Wealthfolio validation fields', () => {
  const original = {
    accountId: 'example',
    activityType: 'ADJUSTMENT',
    subtype: 'CONVERSION_OUT',
    sourceRecordId: 'source-row',
    sourceGroupId: 'switch-example',
    isValid: true,
    isDraft: false,
    metadata: { transfer: { sourceOperationDate: '2026-01-01' } },
  } satisfies ActivityImport;
  const validated = {
    ...original,
    metadata: { validator: { symbolResolved: true } },
    warnings: { symbol: ['Review symbol mapping'] },
  } satisfies ActivityImport;

  expect(mergeValidatedActivity(original, validated)).toMatchObject({
    isDraft: false,
    warnings: validated.warnings,
    metadata: {
      transfer: original.metadata.transfer,
      validator: { symbolResolved: true },
    },
  });
});
