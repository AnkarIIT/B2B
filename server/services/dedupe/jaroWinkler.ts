import type { RawDiscoveredBusiness } from '../../../src/shared/contracts.ts';

const CORPORATE_SUFFIXES = [
  'llc',
  'inc',
  'incorporated',
  'corp',
  'corporation',
  'ltd',
  'limited',
  'co',
  'company',
  'pvt',
  'services',
  'group',
  'enterprises',
  'solutions',
  'clinic',
  'practice',
];

/**
 * Normalizes business name by removing corporate designations, special characters, and extra spaces.
 */
export function normalizeBusinessName(name: string): string {
  if (!name) return '';

  let cleaned = name.toLowerCase().trim();

  // Remove punctuation except spaces
  cleaned = cleaned.replace(/[^a-z0-9\s]/g, ' ');

  // Split into tokens
  const words = cleaned.split(/\s+/).filter(Boolean);

  // Filter out suffix words if at the end of the string
  const filteredWords = words.filter((word) => !CORPORATE_SUFFIXES.includes(word));

  return (filteredWords.length > 0 ? filteredWords : words).join(' ');
}

/**
 * Normalizes URL down to clean hostname (e.g., "https://www.example.com/contact?ref=1" -> "example.com")
 */
export function normalizeDomain(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    let clean = url.trim().toLowerCase();
    if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
      clean = 'http://' + clean;
    }
    const parsed = new URL(clean);
    let hostname = parsed.hostname;

    if (hostname.startsWith('www.')) {
      hostname = hostname.substring(4);
    }
    return hostname || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Calculates Jaro Similarity between two strings.
 */
export function jaroSimilarity(s1: string, s2: string): number {
  if (s1 === s2) return 1.0;
  if (!s1.length || !s2.length) return 0.0;

  const matchWindow = Math.floor(Math.max(s1.length, s2.length) / 2) - 1;
  const s1Matches = new Array(s1.length).fill(false);
  const s2Matches = new Array(s2.length).fill(false);

  let matches = 0;
  let transpositions = 0;

  for (let i = 0; i < s1.length; i++) {
    const start = Math.max(0, i - matchWindow);
    const end = Math.min(i + matchWindow + 1, s2.length);

    for (let j = start; j < end; j++) {
      if (s2Matches[j] || s1[i] !== s2[j]) continue;
      s1Matches[i] = true;
      s2Matches[j] = true;
      matches++;
      break;
    }
  }

  if (matches === 0) return 0.0;

  let k = 0;
  for (let i = 0; i < s1.length; i++) {
    if (!s1Matches[i]) continue;
    while (!s2Matches[k]) k++;
    if (s1[i] !== s2[k]) transpositions++;
    k++;
  }

  const m = matches;
  return (m / s1.length + m / s2.length + (m - transpositions / 2) / m) / 3;
}

/**
 * Calculates Jaro-Winkler Similarity between two strings.
 * Standard scaling factor p = 0.1, max prefix length = 4.
 */
export function jaroWinklerDistance(s1: string, s2: string, p = 0.1): number {
  const jaro = jaroSimilarity(s1, s2);
  if (jaro < 0.7) return jaro; // Only apply Winkler boost if baseline Jaro is high

  let prefixLength = 0;
  const maxPrefix = Math.min(4, Math.min(s1.length, s2.length));

  for (let i = 0; i < maxPrefix; i++) {
    if (s1[i] === s2[i]) prefixLength++;
    else break;
  }

  return jaro + prefixLength * p * (1 - jaro);
}

export interface DeduplicatedProspect extends RawDiscoveredBusiness {
  normalizedName: string;
  normalizedDomain?: string;
  mergedSources: string[];
}

/**
 * Deduplicates a list of raw discovered businesses.
 */
export function deduplicateProspects(
  rawList: RawDiscoveredBusiness[],
  similarityThreshold = 0.85
): DeduplicatedProspect[] {
  const result: DeduplicatedProspect[] = [];

  for (const item of rawList) {
    const normName = normalizeBusinessName(item.name);
    const normDomain = normalizeDomain(item.websiteUrl);

    let matchIndex = -1;

    for (let i = 0; i < result.length; i++) {
      const existing = result[i];

      // Match Condition 1: Exact Domain Match
      if (normDomain && existing.normalizedDomain && normDomain === existing.normalizedDomain) {
        matchIndex = i;
        break;
      }

      // Match Condition 2: Phone Match
      if (item.phone && existing.phone && item.phone.replace(/\D/g, '') === existing.phone.replace(/\D/g, '') && item.phone.length >= 7) {
        matchIndex = i;
        break;
      }

      // Match Condition 3: Jaro-Winkler String Similarity on Normalized Name
      const sim = jaroWinklerDistance(normName, existing.normalizedName);
      if (sim >= similarityThreshold) {
        matchIndex = i;
        break;
      }
    }

    if (matchIndex >= 0) {
      // Merge records, preserving rich details
      const existing = result[matchIndex];
      existing.phone = existing.phone || item.phone;
      existing.websiteUrl = existing.websiteUrl || item.websiteUrl;
      existing.normalizedDomain = existing.normalizedDomain || normDomain;
      existing.address = existing.address || item.address;
      existing.lat = existing.lat ?? item.lat;
      existing.lng = existing.lng ?? item.lng;
      if (!existing.mergedSources.includes(item.externalSourceId)) {
        existing.mergedSources.push(item.externalSourceId);
      }
    } else {
      result.push({
        ...item,
        normalizedName: normName,
        normalizedDomain: normDomain,
        mergedSources: [item.externalSourceId],
      });
    }
  }

  return result;
}
