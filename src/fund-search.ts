import type { NetworkAPI } from '@wealthfolio/addon-sdk';
import { isValidIsin, normalizeIsin } from './fund-resolution';

export const FUNDFACTS_SECRET = 'fundfacts-api-key';

export interface FundCandidate {
  isin: string;
  name: string;
  issuer?: string;
  currency?: string;
  shareClass?: string;
  income?: string;
  score: number;
  reasons: string[];
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function words(value: string): string[] {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

function containsWords(haystack: string, needle: string): boolean {
  const haystackWords = words(haystack);
  const needleWords = words(needle);
  return needleWords.length > 0 && haystackWords.some((_, index) =>
    needleWords.every((word, offset) => haystackWords[index + offset] === word),
  );
}

function rank(name: string, candidate: Omit<FundCandidate, 'score' | 'reasons'>) {
  const requested = words(name);
  const found = new Set(words(`${candidate.name} ${candidate.issuer ?? ''} ${candidate.shareClass ?? ''}`));
  const comparable = requested.filter((word) => word.length > 1);
  const matched = comparable.filter((word) => found.has(word)).length;
  let score = comparable.length ? matched / comparable.length : 0;
  const reasons = [`${matched}/${comparable.length} name terms match`];
  const requestedCurrency = name.match(/\b(EUR|USD|GBP|CHF|JPY)\b/i)?.[1]?.toUpperCase();
  if (requestedCurrency) {
    if (!candidate.currency) reasons.push(`Currency ${requestedCurrency}: unknown`);
    else if (candidate.currency.toUpperCase() === requestedCurrency) {
      reasons.push(`Currency ${requestedCurrency} matches`);
      score += 0.2;
    } else {
      reasons.push(`Currency differs: ${candidate.currency}`);
      score -= 0.3;
    }
  }
  const shareClass = name.match(/["“]([^"”]+)["”]/)?.[1]?.trim();
  if (shareClass) {
    if (!candidate.shareClass) reasons.push(`Share class ${shareClass}: verify`);
    else if (containsWords(candidate.shareClass, shareClass)) {
      reasons.push(`Share class ${shareClass} matches`);
      score += 0.2;
    } else {
      reasons.push(`Share class differs: ${candidate.shareClass}`);
      score -= 0.3;
    }
  }
  if (/\bacc\b/i.test(name)) {
    if (!candidate.income) reasons.push('Accumulation: unknown');
    else if (/accumulat/i.test(candidate.income)) {
      reasons.push('Accumulation matches');
      score += 0.1;
    } else {
      reasons.push(`Distribution policy differs: ${candidate.income}`);
      score -= 0.2;
    }
  }
  return { score, reasons };
}

export function parseFundFactsResults(body: string, query: string): FundCandidate[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error('FundFacts returned invalid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || !('results' in parsed) ||
      !Array.isArray(parsed.results)) {
    throw new Error('FundFacts returned an unexpected response.');
  }
  return parsed.results.flatMap((item: unknown) => {
    if (!item || typeof item !== 'object') return [];
    const row = item as Record<string, unknown>;
    const isin = text(row.isin);
    const name = text(row.name);
    if (!isin || !name || !isValidIsin(isin)) return [];
    const candidate = {
      isin: normalizeIsin(isin),
      name,
      issuer: text(row.issuer),
      currency: text(row.currency),
      shareClass: text(row.shareClass),
      income: text(row.income),
    };
    return [{ ...candidate, ...rank(query, candidate) }];
  }).sort((left, right) => right.score - left.score || left.name.localeCompare(right.name));
}

export async function searchFundFacts(
  network: NetworkAPI,
  query: string,
): Promise<FundCandidate[]> {
  const trimmed = query.trim();
  if (!trimmed) throw new Error('Enter a fund name to search.');
  const params = new URLSearchParams({ q: trimmed, limit: '20' });
  const response = await network.request({
    url: `https://fundfactsapi.com/api/v1/search?${params.toString()}`,
    method: 'GET',
    auth: { type: 'bearer', secretKey: FUNDFACTS_SECRET },
    timeoutSecs: 15,
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`FundFacts search failed (HTTP ${response.status}). Check your key or try again.`);
  }
  return parseFundFactsResults(response.body, trimmed);
}
