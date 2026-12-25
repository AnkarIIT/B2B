import { describe, it, expect } from 'vitest';
import { aggregateProspects, flagEvidenceLines, type MarketProspect } from '../aggregator.ts';
import type { InspectionResult } from '../../scraper/inspector.ts';

function inspection(partial: Partial<InspectionResult>): InspectionResult {
  return {
    url: 'https://example.com', reachable: true, https: true, redirected: false,
    openGraph: {}, hasViewport: true, technologies: [], gaps: [], inspectedAt: '2026-01-01T00:00:00Z',
    ...partial,
  };
}

const prospects: MarketProspect[] = [
  { businessId: '1', displayName: 'A', websiteUrl: 'https://a.com', phone: '111', inspection: inspection({ technologies: ['Google Analytics'], gaps: ['Missing mobile viewport meta tag'] }) },
  { businessId: '2', displayName: 'B', websiteUrl: 'https://b.com', phone: null, inspection: inspection({ technologies: ['Calendly (booking)', 'Google Analytics'], gaps: [] }) },
  { businessId: '3', displayName: 'C', websiteUrl: null, phone: '333', inspection: null },
  { businessId: '4', displayName: 'D', websiteUrl: 'https://d.com', phone: '444', inspection: inspection({ gaps: ['Website uses insecure HTTP (no HTTPS)'] }) },
];

describe('aggregateProspects', () => {
  const agg = aggregateProspects(prospects);
  const flag = (k: string) => agg.flags.find((f) => f.key === k)!;

  it('counts cohort sizes correctly', () => {
    expect(agg.total).toBe(4);
    expect(agg.inspectedCount).toBe(3);
    expect(agg.withWebsiteCount).toBe(3);
  });
  it('computes overall-denominator flags', () => {
    expect(flag('no_website')).toMatchObject({ count: 1, denominator: 4, pct: 25 });
    expect(flag('no_phone')).toMatchObject({ count: 1, pct: 25 });
  });
  it('computes inspected-with-website-denominator tech flags', () => {
    // B has booking; A and D lack it → 2/3 ≈ 66.7%
    expect(flag('no_booking')).toMatchObject({ count: 2, denominator: 3, pct: 66.7 });
    expect(flag('no_analytics')).toMatchObject({ count: 1, pct: 33.3 });
    expect(flag('missing_viewport')).toMatchObject({ count: 1, pct: 33.3 });
    expect(flag('http_only')).toMatchObject({ count: 1, pct: 33.3 });
  });
  it('sorts flags by prevalence descending and renders evidence lines', () => {
    expect(agg.flags[0].pct).toBeGreaterThanOrEqual(agg.flags[1].pct);
    const lines = flagEvidenceLines(agg);
    expect(lines.some((l) => l.includes('66.7%'))).toBe(true);
  });
  it('handles empty input without dividing by zero', () => {
    const empty = aggregateProspects([]);
    expect(empty.total).toBe(0);
    expect(empty.flags.every((f) => f.pct === 0)).toBe(true);
  });
});
