import type { DataSourceAdapter, RawDiscoveredBusiness } from '../../../src/shared/contracts.ts';

const USER_AGENT = 'B2BSalesIntelEngine/1.0 (https://github.com/B2BSalesIntel)';

interface CategoryOsmMapping {
  osmTags: Array<{ key: string; value?: string }>;
}

const CATEGORY_MAP: Record<string, CategoryOsmMapping> = {
  hvac: {
    osmTags: [{ key: 'craft', value: 'hvac' }, { key: 'shop', value: 'hvac' }, { key: 'service', value: 'hvac' }],
  },
  plumbing: {
    osmTags: [{ key: 'craft', value: 'plumber' }, { key: 'shop', value: 'plumbing' }],
  },
  dental: {
    osmTags: [{ key: 'amenity', value: 'dentist' }, { key: 'healthcare', value: 'dentist' }],
  },
  medical: {
    osmTags: [{ key: 'amenity', value: 'clinic' }, { key: 'amenity', value: 'doctors' }, { key: 'healthcare', value: 'clinic' }],
  },
  auto_repair: {
    osmTags: [{ key: 'shop', value: 'car_repair' }, { key: 'amenity', value: 'car_repair' }],
  },
  legal: {
    osmTags: [{ key: 'office', value: 'lawyer' }, { key: 'office', value: 'legal' }],
  },
  accounting: {
    osmTags: [{ key: 'office', value: 'tax_advisor' }, { key: 'office', value: 'accountant' }],
  },
  restaurant: {
    osmTags: [{ key: 'amenity', value: 'restaurant' }, { key: 'amenity', value: 'cafe' }],
  },
  real_estate: {
    osmTags: [{ key: 'office', value: 'estate_agent' }],
  },
  general: {
    osmTags: [{ key: 'office' }, { key: 'shop' }, { key: 'craft' }],
  },
};

export class OverpassDataSource implements DataSourceAdapter {
  readonly id = 'osm_overpass' as const;
  readonly label = 'OpenStreetMap (Overpass API)';
  readonly requiresBillingVerification = false;

  async search(query: {
    city: string;
    region: string;
    countryCode: string;
    categoryKey: string;
    limit: number;
  }): Promise<RawDiscoveredBusiness[]> {
    const { city, region, countryCode, categoryKey, limit = 50 } = query;
    const mapping = CATEGORY_MAP[categoryKey.toLowerCase()] || CATEGORY_MAP.general;

    const areaQuery = [city, region, countryCode].filter(Boolean).join(', ');

    // Overpass QL Query
    const tagFilters = mapping.osmTags
      .map((t) => (t.value ? `node["${t.key}"="${t.value}"](area.searchArea); way["${t.key}"="${t.value}"](area.searchArea);` : `node["${t.key}"](area.searchArea); way["${t.key}"](area.searchArea);`))
      .join('\n');

    const overpassQl = `
      [out:json][timeout:25];
      area["name"~"${city}",i]->.searchArea;
      (
        ${tagFilters}
      );
      out body center ${limit};
    `;

    try {
      const response = await fetch('https://overpass-api.de/api/interpreter', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': USER_AGENT,
        },
        body: `data=${encodeURIComponent(overpassQl)}`,
      });

      if (!response.ok) {
        // Fallback to simpler query if area name matching fails
        return await this.searchWithBboxFallback(city, region, mapping, limit);
      }

      const data = await response.json();
      const elements = data.elements || [];

      const results: RawDiscoveredBusiness[] = [];

      for (const el of elements) {
        const tags = el.tags || {};
        const name = tags.name || tags['name:en'] || tags.brand;
        if (!name) continue; // Must have a name to be a valid lead

        const lat = el.lat || (el.center && el.center.lat);
        const lng = el.lon || (el.center && el.center.lon);

        const phone = tags.phone || tags['contact:phone'] || tags['phone:mobile'] || undefined;
        const websiteUrl = tags.website || tags['contact:website'] || tags.url || undefined;

        const street = [tags['addr:housenumber'], tags['addr:street']].filter(Boolean).join(' ');
        const fullAddress = [street, tags['addr:city'] || city, tags['addr:postcode']].filter(Boolean).join(', ');

        results.push({
          sourceName: 'osm_overpass',
          externalSourceId: `osm_${el.type}_${el.id}`,
          name: name.trim(),
          category: categoryKey,
          address: fullAddress || undefined,
          city: tags['addr:city'] || city,
          region: region,
          countryCode: countryCode,
          lat,
          lng,
          phone,
          websiteUrl,
          sourceUrl: `https://www.openstreetmap.org/${el.type}/${el.id}`,
          retrievedAt: new Date().toISOString(),
          rawAttribution: 'Data © OpenStreetMap contributors (ODbL)',
        });

        if (results.length >= limit) break;
      }

      return results;
    } catch (error) {
      console.warn('[Overpass] Primary area query failed, trying Nominatim fallback:', error);
      return await this.searchWithBboxFallback(city, region, mapping, limit);
    }
  }

  private async searchWithBboxFallback(
    city: string,
    region: string,
    mapping: CategoryOsmMapping,
    limit: number
  ): Promise<RawDiscoveredBusiness[]> {
    try {
      // Step 1: Geocode city with Nominatim
      const geoUrl = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(`${city}, ${region}`)}&format=json&limit=1`;
      const geoRes = await fetch(geoUrl, { headers: { 'User-Agent': USER_AGENT } });
      if (!geoRes.ok) return [];

      const geoData = await geoRes.json();
      if (!geoData || geoData.length === 0) return [];

      const bbox = geoData[0].boundingbox; // [southLat, northLat, westLng, eastLng]
      if (!bbox || bbox.length < 4) return [];

      const [s, n, w, e] = bbox;

      const tagFilters = mapping.osmTags
        .map((t) => (t.value ? `node["${t.key}"="${t.value}"](${s},${w},${n},${e}); way["${t.key}"="${t.value}"](${s},${w},${n},${e});` : `node["${t.key}"](${s},${w},${n},${e}); way["${t.key}"](${s},${w},${n},${e});`))
        .join('\n');

      const overpassQl = `
        [out:json][timeout:25];
        (
          ${tagFilters}
        );
        out body center ${limit};
      `;

      const response = await fetch('https://overpass-api.de/api/interpreter', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': USER_AGENT,
        },
        body: `data=${encodeURIComponent(overpassQl)}`,
      });

      if (!response.ok) return [];

      const data = await response.json();
      const elements = data.elements || [];

      const results: RawDiscoveredBusiness[] = [];
      for (const el of elements) {
        const tags = el.tags || {};
        const name = tags.name || tags['name:en'] || tags.brand;
        if (!name) continue;

        const lat = el.lat || (el.center && el.center.lat);
        const lng = el.lon || (el.center && el.center.lon);

        const phone = tags.phone || tags['contact:phone'] || undefined;
        const websiteUrl = tags.website || tags['contact:website'] || tags.url || undefined;
        const street = [tags['addr:housenumber'], tags['addr:street']].filter(Boolean).join(' ');

        results.push({
          sourceName: 'osm_overpass',
          externalSourceId: `osm_${el.type}_${el.id}`,
          name: name.trim(),
          category: 'discovered',
          address: street || undefined,
          city: city,
          region: region,
          lat,
          lng,
          phone,
          websiteUrl,
          sourceUrl: `https://www.openstreetmap.org/${el.type}/${el.id}`,
          retrievedAt: new Date().toISOString(),
          rawAttribution: 'Data © OpenStreetMap contributors (ODbL)',
        });

        if (results.length >= limit) break;
      }

      return results;
    } catch (err) {
      console.error('[Overpass] Fallback query failed:', err);
      return [];
    }
  }
}
