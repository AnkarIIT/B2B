import type { AiOutputContract, OutreachPlaybook, MarketOpportunityReport } from './schemas.ts';

/**
 * Pluggable interface contracts locking the modular monolith boundaries.
 * Zero paid services or unauthorized scrapers are implemented in Phase 0.
 */

export type AiProviderId = 'gemini' | 'openai' | 'anthropic' | 'openrouter' | 'ollama';
export type AiTaskTier = 'tier_1_fast' | 'tier_2_balanced' | 'tier_3_synthesis';
export type DataSourceId = 'osm_overpass' | 'csv_import'; // Google Places deferred until ToS/billing verified
export type CrmAdapterId = 'google_sheets';

export interface AiGenerationRequest {
  tenantId: string;
  userId: string;
  searchRunId?: string;
  taskTier: AiTaskTier;
  modelOverride?: string;
  systemInstruction: string;
  userPayloadJson: string;
  maxOutputTokens: number;
  promptVersion: string;
  kind?: 'audit' | 'outreach' | 'market';
}

export interface AiGenerationResult {
  provider: AiProviderId;
  modelId: string;
  output: AiOutputContract | OutreachPlaybook | MarketOpportunityReport;
  inputTokens: number;
  outputTokens: number;
  estimatedCostMicros: number;
  latencyMs: number;
}

export interface AIProviderAdapter {
  readonly id: AiProviderId;
  readonly isImplemented: boolean;
  isConfigured(): boolean;
  estimateMaxCostMicros(inputChars: number, maxOutputTokens: number, modelId: string): number;
  generateStructured(req: AiGenerationRequest): Promise<AiGenerationResult>;
}

export interface RawDiscoveredBusiness {
  sourceName: DataSourceId;
  externalSourceId: string;
  name: string;
  category: string;
  address?: string;
  city?: string;
  region?: string;
  countryCode?: string;
  lat?: number;
  lng?: number;
  phone?: string;
  websiteUrl?: string;
  sourceUrl?: string;
  retrievedAt: string;
  rawAttribution: string;
}

export interface DataSourceAdapter {
  readonly id: DataSourceId;
  readonly label: string;
  readonly requiresBillingVerification: boolean;
  search(query: {
    city: string;
    region: string;
    countryCode: string;
    categoryKey: string;
    limit: number;
  }): Promise<RawDiscoveredBusiness[]>;
}

export interface CrmSyncPreview {
  adapter: CrmAdapterId;
  creates: number;
  updates: number;
  skips: number;
  conflicts: number;
}

export interface CrmAdapter {
  readonly id: CrmAdapterId;
  previewSync(params: { tenantId: string; sheetId: string; bearerToken: string }): Promise<CrmSyncPreview>;
  pushApproved(params: { tenantId: string; sheetId: string; bearerToken: string; approvalRequestId: string }): Promise<{ writtenRows: number }>;
  pullManualUpdates(params: { tenantId: string; sheetId: string; bearerToken: string }): Promise<{ updatedLeads: number; conflicts: number }>;
}

export interface NotificationAdapter {
  readonly id: 'telegram';
  isConfigured(): boolean;
  sendSafeSummary(event: {
    eventType: 'budget_warning' | 'job_completed' | 'follow_up_due';
    summaryText: string;
  }): Promise<void>;
}

export interface VerifiedIdentity {
  uid: string;
  email: string;
  displayName?: string;
  secondFactorUsed: boolean;
}

export interface AuthProviderAdapter {
  verifyBearerHeader(authorizationHeader: string | undefined): Promise<VerifiedIdentity>;
}
