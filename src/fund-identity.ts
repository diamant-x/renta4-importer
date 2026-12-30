import type {
  FundIdentity,
  OperationRow,
  OperationsSourceFormat,
} from './parser/types';

const normalizeText = (value: string) =>
  value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

const FUND_ALIAS_TOKEN_EQUIVALENTS: Record<string, string> = {
  cap: 'capital',
  ct: 'threadneedle',
  eq: 'equities',
  gl: 'global',
  glb: 'global',
  sm: 'small',
};

const FUND_ALIAS_NOISE_TOKENS = new Set([
  'co',
  'company',
  'fcp',
  'i',
  'investment',
  'inv',
  'sicav',
]);

const FUND_CURRENCY_CODES = new Set([
  'AED',
  'AUD',
  'BGN',
  'BRL',
  'CAD',
  'CHF',
  'CNY',
  'CZK',
  'DKK',
  'EUR',
  'GBP',
  'HKD',
  'HRK',
  'HUF',
  'IDR',
  'ILS',
  'INR',
  'ISK',
  'JPY',
  'KRW',
  'MXN',
  'MYR',
  'NOK',
  'NZD',
  'PHP',
  'PLN',
  'RON',
  'RUB',
  'SAR',
  'SEK',
  'SGD',
  'THB',
  'TRY',
  'TWD',
  'USD',
  'ZAR',
]);

const SHARE_CLASS_TOKENS = new Set([
  'a',
  'ae',
  'b',
  'c',
  'd',
  'n',
  'r',
  'ur',
]);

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

// Cash matching compares every operation with every movement, but fund names
// repeat heavily, so name results are cached to keep the UI responsive.
function memoize<T>(compute: (value: string) => T): (value: string) => T {
  const cache = new Map<string, T>();
  return (value) => {
    let result = cache.get(value);
    if (result === undefined) {
      result = compute(value);
      cache.set(value, result);
    }
    return result;
  };
}

export const normalizeFundAlias = memoize((value: string): string =>
  normalizeText(value)
    .replace(/[“”"'‘’]/g, '')
    .replace(
      /\(\s*([a-z]{3})\s*\)/gi,
      (marker, code: string) =>
        FUND_CURRENCY_CODES.has(code.toUpperCase()) ? ' ' : marker,
    )
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim());

const comparableFundAliasTokens = memoize((value: string): string[] => [
  ...new Set(
    normalizeFundAlias(value)
      .split(' ')
      .filter(Boolean)
      .map((token) => FUND_ALIAS_TOKEN_EQUIVALENTS[token] ?? token)
      .filter((token) => !FUND_ALIAS_NOISE_TOKENS.has(token)),
  ),
]);

function shareClassTokens(tokens: string[]): Set<string> {
  const classes = new Set(
    tokens.filter((token) => SHARE_CLASS_TOKENS.has(token)),
  );
  if (tokens.includes('dist') || tokens.includes('dis')) classes.add('d');
  return classes;
}

function setsEqual(left: Set<string>, right: Set<string>): boolean {
  return left.size === right.size &&
    [...left].every((value) => right.has(value));
}

function tokenMatches(left: string, right: string): boolean {
  if (left === right) return true;
  const shorter = left.length <= right.length ? left : right;
  const longer = left.length <= right.length ? right : left;
  return shorter.length >= 4 && longer.startsWith(shorter);
}

function shareClassesMatch(
  leftTokens: string[],
  rightTokens: string[],
): boolean {
  const left = shareClassTokens(leftTokens);
  const right = shareClassTokens(rightTokens);
  if (setsEqual(left, right)) return true;
  if (left.has('a') && !right.has('a') && rightTokens.includes('acc')) {
    left.delete('a');
  }
  if (right.has('a') && !left.has('a') && leftTokens.includes('acc')) {
    right.delete('a');
  }
  return setsEqual(left, right);
}

export interface FundAliasSimilarity {
  score: number;
  sharedTokenCount: number;
}

export function fundAliasSimilarity(
  operationName: string,
  movementName: string,
): FundAliasSimilarity {
  const operationAlias = normalizeFundAlias(operationName);
  const movementAlias = normalizeFundAlias(movementName);
  if (!operationAlias || !movementAlias) return {
    score: 0,
    sharedTokenCount: 0,
  };
  if (operationAlias === movementAlias) return {
    score: 1,
    sharedTokenCount: operationAlias.split(' ').length,
  };

  const operationTokens = comparableFundAliasTokens(operationName);
  const movementTokens = comparableFundAliasTokens(movementName);
  if (
    !shareClassesMatch(operationTokens, movementTokens)
  ) {
    return { score: 0, sharedTokenCount: 0 };
  }

  const remainingMovement = new Set(movementTokens);
  let sharedTokenCount = 0;
  for (const operationToken of operationTokens) {
    const match = [...remainingMovement].find((movementToken) =>
      tokenMatches(operationToken, movementToken),
    );
    if (!match) continue;
    sharedTokenCount += 1;
    remainingMovement.delete(match);
  }
  if (sharedTokenCount === 0) return { score: 0, sharedTokenCount: 0 };

  const dice =
    (2 * sharedTokenCount) / (operationTokens.length + movementTokens.length);
  const operationCoverage = sharedTokenCount / operationTokens.length;
  const movementCoverage = sharedTokenCount / movementTokens.length;
  return {
    score: 0.5 * dice + 0.25 * operationCoverage + 0.25 * movementCoverage,
    sharedTokenCount,
  };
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
