import { getBusinessForTenant, getOfferingForSearchRun, mergeBusinessInspection } from '../../../src/db/repository.ts';
import { inspectWebsite, type InspectionResult } from '../scraper/inspector.ts';
import { generateWithProviders, hashGenerationInput, type GenerationOutcome } from './generators.ts';
import { generateOutreachPlaybook } from './outreachGenerator.ts';

export const AUDIT_PROMPT_VERSION = 'business-audit-v1';

const AUDIT_SYSTEM = `You are a B2B sales intelligence analyst. Return ONLY a JSON object (no markdown) matching exactly:
{"summary":string,"reasoning":string,"evidence":[{"claim":string,"sourceRef":string,"sourceUrl":string optional,"retrievedAt":string}],"missing_information":[string],"assumptions_and_uncertainty":{"confidence":"low"|"medium"|"high","assumptions":[string],"uncertainty_notes":[string]}}
Rules: "evidence" items are VERIFIED FACTS observable in the provided inspection JSON only — cite the inspected URL in sourceRef/sourceUrl and use the inspection timestamp as retrievedAt. Never invent metrics. Put inferences in assumptions_and_uncertainty.assumptions. Put anything you could not verify in missing_information.`;

export interface LeadAuditOutcome {
  business: NonNullable<Awaited<ReturnType<typeof getBusinessForTenant>>>['business'];
  inspection: InspectionResult;
  audit: GenerationOutcome;
  outreach?: GenerationOutcome;
}

/** Inspect → (cache/budget/provider) → evidence-backed audit → outreach playbook. Returns null if business not in tenant. */
export async function generateLeadAudit(params: {
  tenantId: string; userId: string; businessId: string; includeOutreach?: boolean;
}): Promise<LeadAuditOutcome | null> {
  const found = await getBusinessForTenant(params.tenantId, params.businessId);
  if (!found) return null;
  const { business, searchRunId } = found;

  const inspection = await inspectWebsite(business.websiteUrl);
  await mergeBusinessInspection(params.tenantId, business.id, inspection as unknown as Record<string, unknown>);

  const offering = await getOfferingForSearchRun(params.tenantId, searchRunId);
  const bizPayload = {
    name: business.displayName, category: business.category, phone: business.phoneE164,
    websiteUrl: business.websiteUrl, address: business.address, city: business.city,
  };
  const offeringPayload = offering ? {
    name: offering.name, description: offering.description,
    targetPainPoints: offering.targetPainPoints, priceRangeLabel: offering.priceRangeLabel,
  } : null;

  const inputContentHash = hashGenerationInput({ biz: bizPayload, inspection, offering: offeringPayload, v: AUDIT_PROMPT_VERSION });
  const audit = await generateWithProviders({
    tenantId: params.tenantId, userId: params.userId, searchRunId,
    businessId: business.id, offeringId: offering?.id ?? null,
    artifactType: 'business_audit', kind: 'audit', operation: 'business_audit',
    promptVersion: AUDIT_PROMPT_VERSION, systemInstruction: AUDIT_SYSTEM,
    userPayloadJson: JSON.stringify({ business: bizPayload, inspection, offering: offeringPayload }),
    inputContentHash, maxOutputTokens: 2500,
  });

  let outreach: GenerationOutcome | undefined;
  if (params.includeOutreach && (audit.result || audit.cached)) {
    const auditSummary = ((audit.result?.output as { summary?: string } | undefined)?.summary
      ?? (audit.artifact?.outputJson?.summary as string | undefined)) || '';
    outreach = await generateOutreachPlaybook({
      tenantId: params.tenantId, userId: params.userId, searchRunId,
      businessId: business.id, offeringId: offering?.id ?? null,
      business: bizPayload, inspection, offering: offeringPayload, auditSummary,
    });
  }
  return { business, inspection, audit, outreach };
}
