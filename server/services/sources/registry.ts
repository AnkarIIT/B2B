import type { DataSourceAdapter, DataSourceId } from '../../../src/shared/contracts.ts';
import { OverpassDataSource } from './overpass.ts';

const overpassAdapter = new OverpassDataSource();

export const DATA_SOURCE_REGISTRY: Record<DataSourceId, DataSourceAdapter> = {
  osm_overpass: overpassAdapter,
  csv_import: {
    id: 'csv_import',
    label: 'Manual CSV Import',
    requiresBillingVerification: false,
    async search() {
      throw new Error('CSV import pipeline requires direct file upload payload.');
    },
  },
};

export function listDataSourceMetadata() {
  return [
    {
      id: 'osm_overpass',
      label: 'OpenStreetMap (Overpass API)',
      status: 'active' as const,
      requiresBillingVerification: false,
    },
    {
      id: 'csv_import',
      label: 'Manual CSV Import',
      status: 'active' as const,
      requiresBillingVerification: false,
    },
    {
      id: 'google_places_deferred',
      label: 'Google Places API (Deferred)',
      status: 'tos_verification_required' as const,
      requiresBillingVerification: true,
    },
  ];
}
