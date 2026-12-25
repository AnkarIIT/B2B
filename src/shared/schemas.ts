import { z } from 'zod';

/**
 * Mandatory structured output contract for every AI-generated artifact
 * (business audits, outreach scripts, objection playbooks, market opportunities).
 */
export const evidenceItemSchema = z.object({
  claim: z.string().min(1).max(600),
  sourceRef: z.string().min(1).max(200),
  sourceUrl: z.string().url().optional(),
  retrievedAt: z.string().min(1).max(64),
});

export const aiOutputContractSchema = z.object({
  summary: z.string().min(1).max(1200),
  reasoning: z.string().min(1).max(2500),
  evidence: z.array(evidenceItemSchema).min(0).max(50),
  missing_information: z.array(z.string().min(1).max(400)).max(30),
  assumptions_and_uncertainty: z.object({
    confidence: z.enum(['low', 'medium', 'high']),
    assumptions: z.array(z.string().min(1).max(400)).max(25),
    uncertainty_notes: z.array(z.string().min(1).max(400)).max(25),
  }),
});

export type EvidenceItem = z.infer<typeof evidenceItemSchema>;
export type AiOutputContract = z.infer<typeof aiOutputContractSchema>;

/** Outreach playbook: base provenance contract + sales assets (Phase 2). */
export const outreachPlaybookSchema = aiOutputContractSchema.extend({
  emailSequence: z.array(z.object({
    step: z.number().int().min(1).max(3),
    subject: z.string().min(1).max(200),
    body: z.string().min(1).max(2000),
    sendDayOffset: z.number().int().min(0).max(30),
  })).length(3),
  linkedinNote: z.string().min(1).max(800),
  callScript: z.string().min(1).max(2500),
  objections: z.array(z.object({
    objection: z.string().min(1).max(300),
    response: z.string().min(1).max(800),
  })).min(1).max(10),
});
export type OutreachPlaybook = z.infer<typeof outreachPlaybookSchema>;

/** Mode 2 market opportunity report (Phase 3). Money figures are model assumptions. */
export const marketOpportunitySchema = z.object({
  title: z.string().min(1).max(200),
  proposedSolution: z.string().min(1).max(1500),
  targetCustomer: z.string().min(1).max(300),
  difficultyScore: z.number().int().min(1).max(5),
  estimatedBuildCostUsd: z.object({ low: z.number().min(0), high: z.number().min(0) }),
  recommendedPricingUsdPerMonth: z.number().min(0),
  estimatedArrUsd: z.object({
    low: z.number().min(0), high: z.number().min(0),
    basis: z.string().min(1).max(600),
  }),
  rankScore: z.number().int().min(1).max(100),
  problemEvidence: z.array(evidenceItemSchema).min(1).max(20),
  verifiedFacts: z.array(z.string().min(1).max(400)).max(25),
  assumptions: z.array(z.string().min(1).max(400)).max(25),
  missingInformation: z.array(z.string().min(1).max(400)).max(25),
});
export type MarketOpportunityReportItem = z.infer<typeof marketOpportunitySchema>;

export const marketOpportunityReportSchema = z.object({
  opportunities: z.array(marketOpportunitySchema).min(1).max(3),
});
export type MarketOpportunityReport = z.infer<typeof marketOpportunityReportSchema>;

/**
 * Shared validation schemas for Phase 0 configuration mutations.
 */
export const updateBudgetSchema = z.object({
  monthlyAiBudgetMicros: z.number().int().min(0).max(500_000_000), // up to $500 hard safety rail
  dailyAiBudgetMicros: z.number().int().min(0).max(100_000_000),
  softAlertPct: z.number().int().min(10).max(100).default(80),
  routingMode: z.enum(['auto', 'manual']),
  preferredProvider: z.enum(['gemini', 'openai', 'anthropic', 'openrouter', 'ollama']),
  confirmPaidUnlock: z.boolean().default(false),
});

export const createOfferingSchema = z.object({
  name: z.string().trim().min(2).max(140),
  description: z.string().trim().min(5).max(1000),
  targetCategory: z.string().trim().min(2).max(100),
  priceRangeLabel: z.string().trim().max(80).default(''),
  targetPainPoints: z.array(z.string().trim().min(1).max(200)).max(15).default([]),
  idealCustomerSignals: z.array(z.string().trim().min(1).max(200)).max(15).default([]),
});

export const createSearchPresetSchema = z.object({
  name: z.string().trim().min(2).max(120),
  city: z.string().trim().min(2).max(100),
  region: z.string().trim().min(2).max(100),
  countryCode: z.string().trim().length(2).default('IN'),
  categoryKey: z.string().trim().min(2).max(100),
  sourceAdapter: z.enum(['osm_overpass', 'csv_import']).default('osm_overpass'),
  isDefault: z.boolean().default(false),
});

export const createInvitationSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  role: z.enum(['admin', 'analyst', 'sales_rep', 'viewer']).default('viewer'),
});

export const updateUserSchema = z.object({
  role: z.enum(['owner', 'admin', 'analyst', 'sales_rep', 'viewer']).optional(),
  status: z.enum(['invited', 'active', 'suspended']).optional(),
}).refine((v) => v.role !== undefined || v.status !== undefined, { message: 'Provide role and/or status.' });

export const createOutreachLogSchema = z.object({
  channel: z.enum(['email', 'phone', 'dm', 'in_person']),
  status: z.enum(['drafted', 'approved', 'sent', 'replied', 'objection', 'converted', 'closed_lost', 'do_not_contact']).default('drafted'),
  notes: z.string().trim().max(1000).default(''),
  objectionTag: z.string().trim().min(1).max(100).optional(),
  nextFollowUpAt: z.string().datetime().optional(),
});

export type UpdateBudgetInput = z.infer<typeof updateBudgetSchema>;
export type CreateOfferingInput = z.infer<typeof createOfferingSchema>;
export type CreateSearchPresetInput = z.infer<typeof createSearchPresetSchema>;

/**
 * Seed defaults locked in Phase 0 for Patna, Bihar dental/private healthcare clinics.
 */
export const PHASE0_DEFAULTS = {
  jurisdiction: 'India (DPDP Act 2023 — verify officially before commercial use)',
  defaultMonthlyBudgetMicros: 0, // Strict $0 free-tier / manual approval gate
  defaultDailyBudgetMicros: 0,
  primarySeed: {
    name: 'Patna Dental & Private Clinics',
    city: 'Patna',
    region: 'Bihar',
    countryCode: 'IN',
    categoryKey: 'dental_healthcare_clinic',
    categoryLabel: 'Dental & Private Healthcare Clinics',
    sourceAdapter: 'osm_overpass' as const,
  },
  secondarySeed: {
    name: 'Jodhpur Dental & Private Clinics',
    city: 'Jodhpur',
    region: 'Rajasthan',
    countryCode: 'IN',
    categoryKey: 'dental_healthcare_clinic',
    categoryLabel: 'Dental & Private Healthcare Clinics',
    sourceAdapter: 'osm_overpass' as const,
  },
  sampleOffering: {
    name: 'Custom Clinic Web App & Automated Appointment Portal',
    description:
      'Responsive clinic website with online appointment booking, structured patient records/reminder workflows, and stronger local search presence.',
    targetCategory: 'dental_healthcare_clinic',
    priceRangeLabel: 'Configure in Settings',
    targetPainPoints: [
      'No mobile-friendly website or missing SSL',
      'Phone-only appointment booking with missed after-hours inquiries',
      'Limited digital follow-up or appointment reminder workflow',
      'Weak local visibility for service-specific searches',
    ],
    idealCustomerSignals: [
      'Active clinic listing with missing or outdated website',
      'No online booking link detected',
      'Incomplete public contact or clinic hours metadata',
      'High local competition cluster indicating differentiation opportunity',
    ],
  },
} as const;
