import type { ActivityImport } from '@wealthfolio/addon-sdk';
import { expect, it } from 'vitest';
import { selectValidatedActivities } from '../src/import-selection';

it('never sends only one conversion leg when the other is duplicate or invalid', () => {
  const common = {
    accountId: 'example',
    activityType: 'ADJUSTMENT',
    sourceGroupId: 'switch-example',
    isValid: true,
    isDraft: false,
  } satisfies ActivityImport;
  const out: ActivityImport = { ...common, subtype: 'CONVERSION_OUT' };
  const incoming: ActivityImport = { ...common, subtype: 'CONVERSION_IN' };
  expect(selectValidatedActivities([out, incoming])).toHaveLength(2);
  expect(selectValidatedActivities([out, { ...incoming, duplicateOfId: 'existing' }])).toHaveLength(0);
  expect(selectValidatedActivities([out, { ...incoming, isValid: false }])).toHaveLength(0);
  expect(selectValidatedActivities([out])).toHaveLength(0);
});
