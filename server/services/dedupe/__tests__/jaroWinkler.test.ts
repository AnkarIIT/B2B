import { describe, it, expect } from 'vitest';
import {
  normalizeBusinessName,
  normalizeDomain,
  jaroWinklerDistance,
  deduplicateProspects,
} from '../jaroWinkler.ts';
import type { RawDiscoveredBusiness } from '../../../../src/shared/contracts.ts';

describe('Jaro-Winkler & Deduplication Engine', () => {
  it('should normalize business names correctly', () => {
    expect(normalizeBusinessName('Austin HVAC Services LLC')).toBe('austin hvac');
    expect(normalizeBusinessName('Apex Dental Practice, Inc.')).toBe('apex dental');
  });

  it('should normalize domains correctly', () => {
    expect(normalizeDomain('https://www.austinhvac.com/contact')).toBe('austinhvac.com');
    expect(normalizeDomain('http://apexdental.org')).toBe('apexdental.org');
    expect(normalizeDomain(undefined)).toBeUndefined();
  });

  it('should calculate accurate Jaro-Winkler similarity scores', () => {
    // Identical
    expect(jaroWinklerDistance('austin hvac', 'austin hvac')).toBe(1.0);
    // Slight typo
    const score = jaroWinklerDistance('austin hvac', 'austin hvacs');
    expect(score).toBeGreaterThan(0.9);
    // Completely different
    expect(jaroWinklerDistance('austin hvac', 'dr smith dental')).toBeLessThan(0.6);
  });

  it('should deduplicate prospects by domain, phone, or name similarity', () => {
    const mockProspects: RawDiscoveredBusiness[] = [
      {
        sourceName: 'osm_overpass',
        externalSourceId: 'osm_1',
        name: 'Austin HVAC Services LLC',
        category: 'hvac',
        websiteUrl: 'https://www.austinhvac.com',
        phone: '512-555-0199',
        city: 'Austin',
        retrievedAt: new Date().toISOString(),
        rawAttribution: 'OSM',
      },
      {
        sourceName: 'osm_overpass',
        externalSourceId: 'osm_2',
        name: 'Austin HVAC Services',
        category: 'hvac',
        websiteUrl: 'http://austinhvac.com',
        phone: '512-555-0199',
        city: 'Austin',
        retrievedAt: new Date().toISOString(),
        rawAttribution: 'OSM',
      },
      {
        sourceName: 'osm_overpass',
        externalSourceId: 'osm_3',
        name: 'Capital City Plumbing Group',
        category: 'plumbing',
        websiteUrl: 'https://capitalplumbing.com',
        city: 'Austin',
        retrievedAt: new Date().toISOString(),
        rawAttribution: 'OSM',
      },
    ];

    const deduplicated = deduplicateProspects(mockProspects);
    expect(deduplicated.length).toBe(2); // The 2 Austin HVAC entries should be merged into 1
    expect(deduplicated[0].mergedSources).toContain('osm_1');
    expect(deduplicated[0].mergedSources).toContain('osm_2');
  });
});
