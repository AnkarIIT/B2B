import type { InspectionResult } from '../scraper/inspector.ts';
import { generateWithProviders, hashGenerationInput, type GenerationOutcome } from './generators.ts';

export const OUTREACH_PROMPT_VERSION = 'outreach-playbook-v1';

const OUTREACH_SYSTEM = `You are a B2B sales copywriter. Return ONLY a JSON object (no markdown) matching exactly:
{"summary":string,"reasoning":string,"evidence":[{"claim":string,"sourceRef":string,"sourceUrl":string optional,"retrievedAt":string}],"missing_information":[string],"assumptions_and_uncertainty":{"confidence":"low"|"medium"|"high","assumptions":[string],"uncertainty_notes":[string]},"emailSequence":[{"step":1,"subject":string,"body":string,"sendDayOffset":number},{"step":2,...},{"step":3,...}],"linkedinNote":string,"callScript":string,"objections":[{"objection":string,"response":string}]}
Rules: personalize ONLY from verified facts in the provided inspection/audit. "evidence" = verified facts with citations. Never invent company details, names of people, or metrics. Keep emails short and non-spammy; no bulk sending is implied.`;

export async function generateOutreachPlaybook(params: {
  tenantId: string; userId: string; searchRunId?: string | null;
  businessId: string; offeringId?: string | null;
  business: Record<string, unknown>; inspection: InspectionResult;
  offering: Record<string, unknown> | null; auditSummary: string;
}): Promise<GenerationOutcome> {
  const inputContentHash = hashGenerationInput({
    biz: params.business, inspection: params.inspection,
    offering: params.offering, auditSummary: params.auditSummary, v: OUTREACH_PROMPT_VERSION,
  });
  return generateWithProviders({
    tenantId: params.tenantId, userId: params.userId, searchRunId: params.searchRunId,
    businessId: params.businessId, offeringId: params.offeringId,
    artifactType: 'outreach_script', kind: 'outreach', operation: 'outreach_playbook',
    promptVersion: OUTREACH_PROMPT_VERSION, systemInstruction: OUTREACH_SYSTEM,
    userPayloadJson: JSON.stringify({
      business: params.business, inspection: params.inspection,
      offering: params.offering, auditSummary: params.auditSummary,
    }),
    inputContentHash, maxOutputTokens: 3500,
  });
}
