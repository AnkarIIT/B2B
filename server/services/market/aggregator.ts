import type { InspectionResult } from '../scraper/inspector.ts';

export interface MarketProspect {
  businessId: string;
  displayName: string;
  websiteUrl?: string | null;
  phone?: string | null;
  inspection?: InspectionResult | null;
}

export interface GapFlag {
  key: string;
  label: string;
  count: number;
  /** % of `denominator` prospects exhibiting the gap, rounded to 1 decimal. */
  pct: number;
  denominator: number;
  businessIds: string[];
}

export interface MarketAggregate {
  total: number;
  inspectedCount: number;
  withWebsiteCount: number;
  flags: GapFlag[];
  generatedAt: string;
}

const pctOf = (count: number, denominator: number) =>
  denominator === 0 ? 0 : Math.round((count / denominator) * 1000) / 10;

/**
 * Deterministic cross-prospect gap aggregation (Phase 3, no AI).
 * Denominators: overall flags use all prospects; website-tech flags use only
 * inspected prospects that have a website (absence of a signature we detect
 * is evidence of a gap only within that inspected-with-website cohort).
 */
export function aggregateProspects(prospects: MarketProspect[]): MarketAggregate {
  const inspected = prospects.filter((p) => p.inspection);
  const withWebsite = inspected.filter((p) => p.inspection!.url);
  const tech = (name: string) => withWebsite.filter((p) => p.inspection!.technologies.includes(name));

  const flag = (
    key: string, label: string, cohort: MarketProspect[], hits: MarketProspect[],
  ): GapFlag => ({
    key, label,
    count: hits.length,
    pct: pctOf(hits.length, cohort.length),
    denominator: cohort.length,
    businessIds: hits.map((p) => p.businessId),
  });

  const hasGap = (p: MarketProspect, substr: string) =>
    (p.inspection?.gaps ?? []).some((g) => g.toLowerCase().includes(substr));

  const flags: GapFlag[] = [
    flag('no_website', 'No website on record', prospects, prospects.filter((p) => !p.websiteUrl)),
    flag('no_phone', 'No phone listed', prospects, prospects.filter((p) => !p.phone)),
    flag('unreachable', 'Website unreachable / inspection failed', inspected,
      inspected.filter((p) => !p.inspection!.reachable && p.inspection!.url)),
    flag('http_only', 'Website is HTTP-only (no HTTPS)', withWebsite,
      withWebsite.filter((p) => hasGap(p, 'insecure http'))),
    flag('missing_viewport', 'Missing mobile viewport tag', withWebsite,
      withWebsite.filter((p) => hasGap(p, 'viewport'))),
    flag('missing_meta_description', 'Missing meta description', withWebsite,
      withWebsite.filter((p) => hasGap(p, 'meta description'))),
    flag('slow', 'Slow homepage response (>3s)', withWebsite,
      withWebsite.filter((p) => hasGap(p, 'slow response'))),
    flag('no_booking', 'No detected online booking widget (Calendly/Mindbody)', withWebsite,
      withWebsite.filter((p) => !p.inspection!.technologies.some((t) => t.includes('(booking)')))),
    flag('no_analytics', 'No detected analytics (GA/GTM)', withWebsite,
      withWebsite.filter((p) => !p.inspection!.technologies.includes('Google Analytics'))),
    flag('no_live_chat', 'No detected live chat', withWebsite,
      withWebsite.filter((p) => !p.inspection!.technologies.includes('Live chat'))),
  ];

  // Deterministic rank: prevalence within cohort, descending.
  flags.sort((a, b) => b.pct - a.pct || b.count - a.count);

  return {
    total: prospects.length,
    inspectedCount: inspected.length,
    withWebsiteCount: withWebsite.length,
    flags,
    generatedAt: new Date().toISOString(),
  };
}

/** Human-readable evidence lines, e.g. "75% of prospects lack online booking". */
export function flagEvidenceLines(agg: MarketAggregate): string[] {
  return agg.flags
    .filter((f) => f.count > 0)
    .map((f) => `${f.pct}% of ${f.denominator} prospects (${f.count}) — ${f.label}`);
}
