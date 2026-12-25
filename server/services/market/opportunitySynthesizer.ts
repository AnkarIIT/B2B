import { saveMarketOpportunities } from '../../../src/db/repository.ts';
import type { MarketOpportunityReport } from '../../../src/shared/schemas.ts';
import { generateWithProviders, hashGenerationInput, type GenerationOutcome } from '../ai/generators.ts';
import { aggregateProspects, flagEvidenceLines, type MarketProspect } from './aggregator.ts';

export const MARKET_PROMPT_VERSION = 'market-opportunity-v1';

const MARKET_SYSTEM = `You are a product strategist analyzing underserved B2B markets. Return ONLY a JSON object (no markdown) matching exactly:
{"opportunities":[{"title":string,"proposedSolution":string,"targetCustomer":string,"difficultyScore":1-5 integer,"estimatedBuildCostUsd":{"low":number,"high":number},"recommendedPricingUsdPerMonth":number,"estimatedArrUsd":{"low":number,"high":number,"basis":string},"rankScore":1-100 integer,"problemEvidence":[{"claim":string,"sourceRef":string,"sourceUrl":string optional,"retrievedAt":string}],"verifiedFacts":[string],"assumptions":[string],"missingInformation":[string]}]}
Rules: base opportunities ONLY on the aggregate gap statistics provided. verifiedFacts/problemEvidence must restate those statistics with counts — never invent new market data. difficultyScore, build cost, pricing and ARR are ESTIMATES: put them in "assumptions" and explain the ARR basis (addressable businesses x realistic adoption x price). Put unverifiable items (competitor landscape, willingness to pay, true addressable market size) in missingInformation. Return 1-3 opportunities ranked by evidence strength (rankScore).`;

const fmtUsd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

/**
 * Aggregate a run's prospects deterministically, then (budget permitting)
 * synthesize opportunities and persist them to market_opportunities.
 */
export async function analyzeMarket(params: {
  tenantId: string; userId: string; searchRunId: string;
  runMeta: { category: string; locationQuery: string };
  prospects: MarketProspect[];
}): Promise<{
  aggregate: ReturnType<typeof aggregateProspects>;
  opportunities: Awaited<ReturnType<typeof saveMarketOpportunities>>;
  aiBlocked?: string;
  insufficientSample: boolean;
}> {
  const aggregate = aggregateProspects(params.prospects);
  const insufficientSample = aggregate.total < 10;

  // Don't spend AI credits inventing a market from a handful of prospects.
  if (insufficientSample) {
    return { aggregate, opportunities: [], aiBlocked: `Only ${aggregate.total} prospects in this run (need ≥10). Run a broader discovery first.`, insufficientSample };
  }

  const evidenceLines = flagEvidenceLines(aggregate);
  const inputContentHash = hashGenerationInput({
    category: params.runMeta.category, location: params.runMeta.locationQuery,
    flags: aggregate.flags.map((f) => ({ k: f.key, c: f.count, d: f.denominator })),
    v: MARKET_PROMPT_VERSION,
  });

  const outcome: GenerationOutcome = await generateWithProviders({
    tenantId: params.tenantId, userId: params.userId, searchRunId: params.searchRunId,
    businessId: null, artifactType: null,
    kind: 'market', operation: 'market_opportunity',
    promptVersion: MARKET_PROMPT_VERSION, systemInstruction: MARKET_SYSTEM,
    userPayloadJson: JSON.stringify({
      category: params.runMeta.category,
      location: params.runMeta.locationQuery,
      totalProspects: aggregate.total,
      inspectedCount: aggregate.inspectedCount,
      aggregateFlags: aggregate.flags.map((f) => ({ label: f.label, count: f.count, denominator: f.denominator, pct: f.pct })),
      evidenceLines,
    }),
    inputContentHash, maxOutputTokens: 3000,
  });

  const report = outcome.result?.output as MarketOpportunityReport | undefined;
  if (!report) return { aggregate, opportunities: [], aiBlocked: outcome.blockedReason, insufficientSample };

  const saved = await saveMarketOpportunities({
    tenantId: params.tenantId, searchRunId: params.searchRunId,
    items: report.opportunities.map((o) => ({
      title: o.title,
      problemEvidence: o.problemEvidence as unknown as Array<Record<string, unknown>>,
      proposedSolution: `${o.proposedSolution} Target customer: ${o.targetCustomer}`,
      difficultyLevel: `${o.difficultyScore}/5`,
      estCostRange: `${fmtUsd(o.estimatedBuildCostUsd.low)}–${fmtUsd(o.estimatedBuildCostUsd.high)}`,
      estPricing: `${fmtUsd(o.recommendedPricingUsdPerMonth)}/mo`,
      estMrrPotential: `${fmtUsd(o.estimatedArrUsd.low)}–${fmtUsd(o.estimatedArrUsd.high)} ARR (${o.estimatedArrUsd.basis})`,
      rankScore: o.rankScore,
      verifiedFacts: o.verifiedFacts,
      assumptions: o.assumptions,
      missingInformation: o.missingInformation,
    })),
  });
  return { aggregate, opportunities: saved, insufficientSample };
}
