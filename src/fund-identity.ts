import type {
  FundIdentity,
  OperationRow,
  OperationsSourceFormat,
} from './parser/types';

const normalizeText = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

export function normalizeIsin(value: string): string {
  return value.trim().toUpperCase();
}

export function isValidIsin(value: string): boolean {
  const isin = normalizeIsin(value);
  if (!/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(isin)) return false;
  const digits = [...isin]
    .map((character) =>
      /[A-Z]/.test(character) ? String(character.charCodeAt(0) - 55) : character,
    )
    .join('');
  let sum = 0;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = Number(digits[index]);
    if ((digits.length - 1 - index) % 2 === 1) digit *= 2;
    sum += Math.floor(digit / 10) + digit % 10;
  }
  return sum % 10 === 0;
}

export function fundIdentityKey(identity: {
  sourceFormat: OperationsSourceFormat;
  fundIsin?: string;
  fundName: string;
  fundCurrency: string;
  fundManager?: string;
}): string {
  const canonicalIsin = identity.fundIsin
    ? normalizeIsin(identity.fundIsin)
    : '';
  return [
    identity.sourceFormat,
    canonicalIsin ||
      [normalizeText(identity.fundName), normalizeText(identity.fundManager ?? '')]
        .filter(Boolean)
        .join('|'),
    identity.fundCurrency.trim().toUpperCase(),
  ].join('|');
}

export function operationFundIdentity(operation: OperationRow): FundIdentity {
  const sourceFormat = operation.sourceFormat ?? 'LEGACY_OPERATIONS';
  const identity = {
    fundName: operation.fundName,
    fundManager: operation.fundManager,
    fundIsin: operation.fundIsin,
    fundCurrency:
      operation.fundCurrency ?? (operation.currencyConfirmed ? 'EUR' : ''),
    sourceFormat,
  } satisfies Omit<FundIdentity, 'key'>;
  return {
    ...identity,
    key: operation.fundIdentityKey ?? fundIdentityKey(identity),
  };
}

export function normalizeFundAlias(value: string): string {
  return normalizeText(value).replace(/\s*\((?:eur|usd)\)\s*$/, '');
}

export function uniqueFundIdentities(operations: OperationRow[]): FundIdentity[] {
  const identities = new Map<string, FundIdentity>();
  for (const operation of operations) {
    const identity = operationFundIdentity(operation);
    if (!identities.has(identity.key)) identities.set(identity.key, identity);
  }
  return [...identities.values()].sort((left, right) =>
    left.fundName.localeCompare(right.fundName) ||
    left.fundCurrency.localeCompare(right.fundCurrency) ||
    left.key.localeCompare(right.key),
  );
}
