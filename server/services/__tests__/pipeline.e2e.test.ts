import { describe, it, expect, vi } from 'vitest';
import { deduplicateProspects } from '../dedupe/jaroWinkler.ts';
import { calculateLeadScores } from '../scoring/leadScorer.ts';
import { inspectWebsite } from '../scraper/inspector.ts';
import { aggregateProspects, type MarketProspect } from '../market/aggregator.ts';
import { evaluateBudget } from '../ai/budget.ts';
import { diffSheetRows, leadToSheetRow, CRM_COLUMNS, type CrmLeadRow } from '../crm/googleSheets.ts';
import type { RawDiscoveredBusiness } from '../../../src/shared/contracts.ts';

/**
 * Phase 5 E2E (service-level): Discovery fixtures -> dedupe -> deterministic
 * scoring -> scraper (injected fetch) -> market aggregation -> CRM sheet
 * preview diff. DB persistence is substituted with the in-memory row shapes
 * the repository writes, since this repo has no test Postgres; the budget
 * gate is asserted blocked at $0 while deterministic stages still produce
 * results (the Phase 5 acceptance fallback).
 */
const html = (title: string, extra = '') => `<html><head><title>${title}</title>${extra}</head><body>x</body></html>`;
const PAGES: Record<string, string> = {
  'https://austinhvac.com': html('Austin HVAC', '<meta name="viewport" content="width=device-width">'),
  'https://capitalplumbing.com': html('Capital Plumbing'),
};
const fakeFetch = vi.fn(async (url: unknown) => {
  const body = PAGES[String(url).replace(/\/$/, '')] ?? PAGES['https://austinhvac.com'];
  return new Response(body, { status: 200, headers: { 'content-type': 'text/html' } });
});
const publicResolver = async () => ['93.184.216.34'];

const discovered: RawDiscoveredBusiness[] = [
  { sourceName: 'osm_overpass', externalSourceId: '1', name: 'Austin HVAC Services LLC', category: 'hvac', websiteUrl: 'https://www.austinhvac.com', phone: '512-555-0199', city: 'Austin', retrievedAt: '2026-01-01T00:00:00Z', rawAttribution: 'OSM' },
  { sourceName: 'osm_overpass', externalSourceId: '2', name: 'Austin HVAC Services', category: 'hvac', websiteUrl: 'http://austinhvac.com', phone: '512-555-0199', city: 'Austin', retrievedAt: '2026-01-01T00:00:00Z', rawAttribution: 'OSM' },
  { sourceName: 'osm_overpass', externalSourceId: '3', name: 'Capital City Plumbing', category: 'plumbing', websiteUrl: 'https://capitalplumbing.com', city: 'Austin', retrievedAt: '2026-01-01T00:00:00Z', rawAttribution: 'OSM' },
  { sourceName: 'osm_overpass', externalSourceId: '4', name: 'Lone Star Electric', category: 'electrician', city: 'Austin', retrievedAt: '2026-01-01T00:00:00Z', rawAttribution: 'OSM' },
];

describe('E2E pipeline: discovery -> scoring -> scrape -> aggregate -> CRM preview', () => {
  it('runs the full deterministic pipeline with $0 budget fallback', async () => {
    // 1. Discovery + dedupe + scoring (Phase 1 stages, real code)
    const deduped = deduplicateProspects(discovered);
    expect(deduped).toHaveLength(3);
    const scored = deduped.map((d) => ({ prospect: d, score: calculateLeadScores(d) }));

    // 2. Scraper over deduped prospects (Phase 2 stage, injected fetch)
    const prospects: MarketProspect[] = [];
    for (const { prospect } of scored) {
      const inspection = await inspectWebsite(prospect.websiteUrl, {
        fetchImpl: fakeFetch as unknown as typeof fetch, resolveHost: publicResolver,
      });
      prospects.push({
        businessId: prospect.externalSourceId, displayName: prospect.name,
        websiteUrl: prospect.websiteUrl ?? null, phone: prospect.phone ?? null, inspection,
      });
    }
    expect(prospects[0].inspection?.reachable).toBe(true);

    // 3. Budget gate: paid AI blocked at $0, deterministic stages unaffected (Phase 5 acceptance)
    const decision = evaluateBudget(
      { paidCallsUnlocked: false, monthlyCapMicros: 0, monthlySpentMicros: 0, dailyCapMicros: 0, dailySpentMicros: 0, softAlertPct: 80 },
      10_000,
    );
    expect(decision.allowed).toBe(false);

    // 4. Market aggregation over inspected prospects (Phase 3 stage)
    const agg = aggregateProspects(prospects);
    expect(agg.total).toBe(3);
    expect(agg.flags.find((f) => f.key === 'no_website')).toMatchObject({ count: 1 });
    expect(agg.flags.find((f) => f.key === 'missing_meta_description')!.count).toBeGreaterThan(0);

    // 5. CRM preview: DB-shaped rows -> sheet rows -> diff vs headed sheet (Phase 4 stage)
    const crmRows: CrmLeadRow[] = scored.map(({ prospect, score }) => ({
      businessId: prospect.externalSourceId, displayName: prospect.name, category: prospect.category,
      phone: prospect.phone ?? null, websiteUrl: prospect.websiteUrl ?? null,
      quickRevenueScore: score.quickRevenueScore, longTermScore: score.longTermScore,
      status: 'new',
      topOpportunity: (score.scoringFactors as { quickRevenueReasons?: string[] }).quickRevenueReasons?.[0] ?? '',
      lastContacted: '', doNotContact: false,
    }));
    const desired = crmRows.map(leadToSheetRow);
    const existingSheet = [[...CRM_COLUMNS], desired[0]]; // first prospect already synced identically
    const preview = diffSheetRows(desired, existingSheet);
    expect(preview.skips).toBe(1);
    expect(preview.creates).toHaveLength(2);
    expect(preview.updates).toHaveLength(0);
  });
});
