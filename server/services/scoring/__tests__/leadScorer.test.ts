import { describe, it, expect } from 'vitest';
import { calculateLeadScores } from '../leadScorer.ts';
import type { DeduplicatedProspect } from '../../dedupe/jaroWinkler.ts';

describe('Deterministic Lead Scoring Engine', () => {
  it('should assign a high Quick Revenue Score for prospects with missing site & address', () => {
    const incompleteProspect: DeduplicatedProspect = {
      sourceName: 'osm_overpass',
      externalSourceId: 'osm_101',
      name: 'Local Quick Repair',
      normalizedName: 'local quick repair',
      category: 'auto_repair',
      mergedSources: ['osm_101'],
      retrievedAt: new Date().toISOString(),
      rawAttribution: 'OSM',
    };

    const scores = calculateLeadScores(incompleteProspect);
    expect(scores.quickRevenueScore).toBeGreaterThanOrEqual(70);
    expect(scores.scoringFactors.quickRevenueReasons).toContain(
      'Missing website URL: Immediate opportunity for web development / landing page service.'
    );
  });

  it('should assign a high Long-Term Score for fully equipped digital prospects', () => {
    const completeProspect: DeduplicatedProspect = {
      sourceName: 'osm_overpass',
      externalSourceId: 'osm_102',
      name: 'Apex Dental Care',
      normalizedName: 'apex dental care',
      normalizedDomain: 'apexdental.com',
      websiteUrl: 'https://www.apexdental.com',
      phone: '512-555-0100',
      address: '100 Main St, Austin, TX',
      lat: 30.2672,
      lng: -97.7431,
      category: 'dental',
      mergedSources: ['osm_102'],
      retrievedAt: new Date().toISOString(),
      rawAttribution: 'OSM',
    };

    const scores = calculateLeadScores(completeProspect);
    expect(scores.longTermScore).toBeGreaterThanOrEqual(80);
    expect(scores.quickRevenueScore).toBeLessThan(30);
  });
});
