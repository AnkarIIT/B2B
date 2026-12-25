import crypto from 'crypto';
import { and, asc, count, desc, eq, gte, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  aiArtifacts,
  aiUsageLedger,
  approvalRequests,
  auditLogs,
  businesses,
  crmSyncState,
  invitations,
  marketOpportunities,
  outreachLogs,
  leadScores,
  offerings,
  searchPresets,
  searchRuns,
  tenants,
  users,
} from './schema.ts';
import { PHASE0_DEFAULTS } from '../shared/schemas.ts';
import type { UserRole } from '../shared/permissions.ts';
import { getServerEnv } from '../../server/config/env.ts';

function sanitizeDbError(context: string, error: unknown): Error {
  console.error(`[DB:${context}]`, error);
  return new Error('Database operation failed. Please try again later.', { cause: error });
}

export function hashIp(ip: string | undefined): string | null {
  if (!ip) return null;
  return crypto.createHash('sha256').update(ip).digest('hex').slice(0, 16);
}

const REDACTED_KEYS = ['token', 'secret', 'password', 'apikey', 'authorization', 'cookie'];

export function redactMetadata(input: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    const lower = k.toLowerCase();
    if (REDACTED_KEYS.some((bad) => lower.includes(bad))) {
      clean[k] = '[REDACTED]';
    } else if (typeof v === 'string' && v.length > 240) {
      clean[k] = `${v.slice(0, 240)}…`;
    } else {
      clean[k] = v;
    }
  }
  return clean;
}

export async function recordAuditLog(params: {
  tenantId: string;
  userId?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  ip?: string;
  metadata?: Record<string, unknown>;
}) {
  try {
    await db.insert(auditLogs).values({
      tenantId: params.tenantId,
      userId: params.userId ?? null,
      action: params.action,
      resourceType: params.resourceType,
      resourceId: params.resourceId ?? null,
      ipHash: hashIp(params.ip),
      metadata: redactMetadata(params.metadata ?? {}),
    });
  } catch (error) {
    // Audit write failures are logged server-side without exposing internals
    console.error('[DB:recordAuditLog]', error);
  }
}

export interface WorkspaceUser {
  id: string;
  tenantId: string;
  uid: string;
  email: string;
  displayName: string | null;
  role: UserRole;
  status: 'invited' | 'active' | 'suspended';
  mfaVerifiedAt: Date | null;
}

/**
 * Invite-only user resolver with safe atomic first-run Owner bootstrap.
 * - If users table is completely empty, the first verified Google Sign-In user
 *   (restricted to INITIAL_OWNER_EMAIL if set in env) initializes the private
 *   tenant, seeds Patna/Jodhpur presets + sample offering, and enforces $0 spend cap.
 * - Once any user exists, uninvited emails are rejected with null (caller returns 403).
 */
export async function resolveOrBootstrapUser(identity: {
  uid: string;
  email: string;
  displayName?: string;
  secondFactorUsed: boolean;
  ip?: string;
}): Promise<WorkspaceUser | null> {
  const normalizedEmail = identity.email.trim().toLowerCase();
  try {
    const existing = await db
      .select()
      .from(users)
      .where(eq(users.uid, identity.uid))
      .limit(1);

    if (existing.length > 0) {
      const row = existing[0];
      if (row.status !== 'active') return null;

      await db
        .update(users)
        .set({
          lastLoginAt: new Date(),
          displayName: identity.displayName ?? row.displayName,
          mfaVerifiedAt: identity.secondFactorUsed ? new Date() : row.mfaVerifiedAt,
        })
        .where(eq(users.id, row.id));

      return row as WorkspaceUser;
    }

    // Check pre-invited email match (case-insensitive normalized)
    const invitedMatch = await db
      .select()
      .from(users)
      .where(eq(users.email, normalizedEmail))
      .limit(1);

    if (invitedMatch.length > 0) {
      const row = invitedMatch[0];
      if (row.status === 'suspended') return null;
      // Phase 6: an expired, unaccepted invitation blocks activation.
      const [inv] = await db.select().from(invitations)
        .where(and(eq(invitations.tenantId, row.tenantId), eq(invitations.email, normalizedEmail)))
        .orderBy(desc(invitations.createdAt)).limit(1);
      if (inv && !inv.acceptedAt && inv.expiresAt < new Date()) return null;
      if (inv && !inv.acceptedAt) {
        await db.update(invitations).set({ acceptedAt: new Date() }).where(eq(invitations.id, inv.id));
      }
      const [activated] = await db
        .update(users)
        .set({
          uid: identity.uid,
          status: 'active',
          displayName: identity.displayName ?? row.displayName,
          lastLoginAt: new Date(),
          mfaVerifiedAt: identity.secondFactorUsed ? new Date() : null,
        })
        .where(eq(users.id, row.id))
        .returning();

      await recordAuditLog({
        tenantId: activated.tenantId,
        userId: activated.id,
        action: 'auth.invite_activated',
        resourceType: 'user',
        resourceId: activated.id,
        ip: identity.ip,
        metadata: { role: activated.role },
      });

      return activated as WorkspaceUser;
    }

    // Check whether the workspace has zero users (first-run bootstrap)
    const env = getServerEnv();
    const [{ total }] = await db.select({ total: count() }).from(users);
    if (Number(total) > 0) {
      return null; // Invite-only lock engaged
    }

    if (env.INITIAL_OWNER_EMAIL && env.INITIAL_OWNER_EMAIL.toLowerCase() !== normalizedEmail) {
      return null;
    }

    // Atomically bootstrap the private tenant, owner account, and Phase 0 defaults
    const createdOwner = await db.transaction(async (tx) => {
      const [recheck] = await tx.select({ total: count() }).from(users);
      if (Number(recheck.total) > 0) {
        return null;
      }

      const [tenant] = await tx
        .insert(tenants)
        .values({
          name: 'Private Sales Intelligence Workspace',
          plan: 'private_mvp',
          jurisdiction: 'IN_DPDP_2023',
          monthlyAiBudgetMicros: env.DEFAULT_MONTHLY_AI_BUDGET_MICROS,
          dailyAiBudgetMicros: 0,
          softAlertPct: 80,
          paidCallsUnlocked: false,
          routingMode: 'auto',
          preferredProvider: 'gemini',
        })
        .returning();

      const [owner] = await tx
        .insert(users)
        .values({
          tenantId: tenant.id,
          uid: identity.uid,
          email: normalizedEmail,
          displayName: identity.displayName ?? null,
          role: 'owner',
          status: 'active',
          lastLoginAt: new Date(),
          mfaVerifiedAt: identity.secondFactorUsed ? new Date() : null,
        })
        .returning();

      await tx.insert(offerings).values({
        tenantId: tenant.id,
        name: PHASE0_DEFAULTS.sampleOffering.name,
        description: PHASE0_DEFAULTS.sampleOffering.description,
        targetCategory: PHASE0_DEFAULTS.sampleOffering.targetCategory,
        priceRangeLabel: PHASE0_DEFAULTS.sampleOffering.priceRangeLabel,
        targetPainPoints: [...PHASE0_DEFAULTS.sampleOffering.targetPainPoints],
        idealCustomerSignals: [...PHASE0_DEFAULTS.sampleOffering.idealCustomerSignals],
        isActive: true,
      });

      await tx.insert(searchPresets).values([
        {
          tenantId: tenant.id,
          name: PHASE0_DEFAULTS.primarySeed.name,
          city: PHASE0_DEFAULTS.primarySeed.city,
          region: PHASE0_DEFAULTS.primarySeed.region,
          countryCode: PHASE0_DEFAULTS.primarySeed.countryCode,
          categoryKey: PHASE0_DEFAULTS.primarySeed.categoryKey,
          sourceAdapter: PHASE0_DEFAULTS.primarySeed.sourceAdapter,
          isDefault: true,
        },
        {
          tenantId: tenant.id,
          name: PHASE0_DEFAULTS.secondarySeed.name,
          city: PHASE0_DEFAULTS.secondarySeed.city,
          region: PHASE0_DEFAULTS.secondarySeed.region,
          countryCode: PHASE0_DEFAULTS.secondarySeed.countryCode,
          categoryKey: PHASE0_DEFAULTS.secondarySeed.categoryKey,
          sourceAdapter: PHASE0_DEFAULTS.secondarySeed.sourceAdapter,
          isDefault: false,
        },
      ]);

      await tx.insert(auditLogs).values({
        tenantId: tenant.id,
        userId: owner.id,
        action: 'workspace.bootstrapped',
        resourceType: 'tenant',
        resourceId: tenant.id,
        ipHash: hashIp(identity.ip),
        metadata: {
          primarySeed: 'Patna, Bihar',
          monthlyAiBudgetMicros: env.DEFAULT_MONTHLY_AI_BUDGET_MICROS,
          paidCallsUnlocked: false,
        },
      });

      return owner;
    });

    return createdOwner as WorkspaceUser | null;
  } catch (error) {
    throw sanitizeDbError('resolveOrBootstrapUser', error);
  }
}

export async function getWorkspaceOverview(tenantId: string) {
  try {
    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);

    if (!tenant) return null;

    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

    const [offeringRows, presetRows, recentAuditRows, spendAgg] = await Promise.all([
      db
        .select()
        .from(offerings)
        .where(eq(offerings.tenantId, tenantId))
        .orderBy(desc(offerings.createdAt)),
      db
        .select()
        .from(searchPresets)
        .where(eq(searchPresets.tenantId, tenantId))
        .orderBy(desc(searchPresets.isDefault), desc(searchPresets.createdAt)),
      db
        .select({
          id: auditLogs.id,
          action: auditLogs.action,
          resourceType: auditLogs.resourceType,
          createdAt: auditLogs.createdAt,
          metadata: auditLogs.metadata,
        })
        .from(auditLogs)
        .where(eq(auditLogs.tenantId, tenantId))
        .orderBy(desc(auditLogs.createdAt))
        .limit(12),
      db
        .select({
          totalMicros: sql<number>`COALESCE(SUM(${aiUsageLedger.estimatedCostMicros}), 0)`,
          callCount: count(),
        })
        .from(aiUsageLedger)
        .where(and(eq(aiUsageLedger.tenantId, tenantId), gte(aiUsageLedger.createdAt, monthStart))),
    ]);

    return {
      tenant: {
        id: tenant.id,
        name: tenant.name,
        plan: tenant.plan,
        jurisdiction: tenant.jurisdiction,
        monthlyAiBudgetMicros: tenant.monthlyAiBudgetMicros,
        dailyAiBudgetMicros: tenant.dailyAiBudgetMicros,
        softAlertPct: tenant.softAlertPct,
        paidCallsUnlocked: tenant.paidCallsUnlocked,
        routingMode: tenant.routingMode,
        preferredProvider: tenant.preferredProvider,
      },
      monthlySpend: {
        spentMicros: Number(spendAgg[0]?.totalMicros ?? 0),
        callCount: Number(spendAgg[0]?.callCount ?? 0),
      },
      offerings: offeringRows,
      searchPresets: presetRows,
      recentAuditLogs: recentAuditRows,
    };
  } catch (error) {
    throw sanitizeDbError('getWorkspaceOverview', error);
  }
}

export async function createSearchRun(params: {
  tenantId: string;
  userId: string;
  mode: 'sales_intel' | 'market_discovery';
  city: string;
  region: string;
  countryCode: string;
  categoryKey: string;
  offeringId?: string;
}) {
  try {
    const [run] = await db
      .insert(searchRuns)
      .values({
        tenantId: params.tenantId,
        createdBy: params.userId,
        mode: params.mode,
        locationQuery: `${params.city}, ${params.region}`,
        category: params.categoryKey,
        offeringId: params.offeringId ?? null,
        sourceAdapter: 'osm_overpass',
        status: 'running',
      })
      .returning();
    return run;
  } catch (error) {
    throw sanitizeDbError('createSearchRun', error);
  }
}

export async function saveDiscoveryResults(params: {
  tenantId: string;
  searchRunId: string;
  items: Array<{
    dedupe: import('../../server/services/dedupe/jaroWinkler.ts').DeduplicatedProspect;
    score: import('../../server/services/scoring/leadScorer.ts').LeadScoreResult;
  }>;
}) {
  try {
    let savedCount = 0;

    for (let i = 0; i < params.items.length; i++) {
      const { dedupe, score } = params.items[i];
      const contentHash = crypto.createHash('sha256').update(`${dedupe.normalizedName}:${dedupe.websiteUrl || ''}:${dedupe.phone || ''}`).digest('hex');

      const [biz] = await db
        .insert(businesses)
        .values({
          tenantId: params.tenantId,
          normalizedName: dedupe.normalizedName,
          displayName: dedupe.name,
          phoneE164: dedupe.phone ?? null,
          websiteDomain: dedupe.normalizedDomain ?? null,
          websiteUrl: dedupe.websiteUrl ?? null,
          address: dedupe.address ?? null,
          city: dedupe.city ?? null,
          region: dedupe.region ?? null,
          countryCode: dedupe.countryCode ?? 'IN',
          lat: dedupe.lat ?? null,
          lng: dedupe.lng ?? null,
          category: dedupe.category,
          sourceName: 'osm_overpass',
          externalSourceId: dedupe.externalSourceId,
          sourceRefs: [{ source: dedupe.sourceName, ref: dedupe.externalSourceId, url: dedupe.sourceUrl, attribution: dedupe.rawAttribution }],
          contentHash,
          retentionExpiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
        })
        .onConflictDoUpdate({
          target: [businesses.tenantId, businesses.sourceName, businesses.externalSourceId],
          set: {
            phoneE164: dedupe.phone ?? sql`${businesses.phoneE164}`,
            websiteUrl: dedupe.websiteUrl ?? sql`${businesses.websiteUrl}`,
            lastVerifiedAt: new Date(),
          },
        })
        .returning();

      await db.insert(leadScores).values({
        tenantId: params.tenantId,
        searchRunId: params.searchRunId,
        businessId: biz.id,
        quickRevenueScore: score.quickRevenueScore,
        longTermScore: score.longTermScore,
        scoreBreakdown: score.scoringFactors,
        rankPosition: i + 1,
        status: 'new',
      });

      savedCount++;
    }

    await db
      .update(searchRuns)
      .set({
        status: 'completed',
        resultCount: savedCount,
        dedupedCount: savedCount,
        completedAt: new Date(),
      })
      .where(eq(searchRuns.id, params.searchRunId));

    return savedCount;
  } catch (error) {
    throw sanitizeDbError('saveDiscoveryResults', error);
  }
}

export async function getScoredLeads(tenantId: string, searchRunId?: string) {
  try {
    const baseQuery = db
      .select({
        scoreId: leadScores.id,
        quickRevenueScore: leadScores.quickRevenueScore,
        longTermScore: leadScores.longTermScore,
        scoreBreakdown: leadScores.scoreBreakdown,
        status: leadScores.status,
        rankPosition: leadScores.rankPosition,
        businessId: businesses.id,
        displayName: businesses.displayName,
        websiteUrl: businesses.websiteUrl,
        websiteDomain: businesses.websiteDomain,
        phone: businesses.phoneE164,
        address: businesses.address,
        city: businesses.city,
        category: businesses.category,
        lat: businesses.lat,
        lng: businesses.lng,
      })
      .from(leadScores)
      .innerJoin(businesses, eq(leadScores.businessId, businesses.id))
      .where(
        and(
          eq(leadScores.tenantId, tenantId),
          searchRunId ? eq(leadScores.searchRunId, searchRunId) : sql`true`
        )
      )
      .orderBy(desc(leadScores.quickRevenueScore));

    return await baseQuery;
  } catch (error) {
    throw sanitizeDbError('getScoredLeads', error);
  }
}

// --- Phase 2: inspection & AI artifacts (all tenant-scoped) ---

export async function getBusinessForTenant(tenantId: string, businessId: string) {
  const [biz] = await db.select().from(businesses)
    .where(and(eq(businesses.tenantId, tenantId), eq(businesses.id, businessId))).limit(1);
  if (!biz) return null;
  const [score] = await db.select({ searchRunId: leadScores.searchRunId })
    .from(leadScores).where(eq(leadScores.businessId, businessId)).orderBy(desc(leadScores.createdAt)).limit(1);
  return { business: biz, searchRunId: score?.searchRunId ?? null };
}

export async function mergeBusinessInspection(tenantId: string, businessId: string, inspection: Record<string, unknown>) {
  const [biz] = await db.select({ verifiedFacts: businesses.verifiedFacts }).from(businesses)
    .where(and(eq(businesses.tenantId, tenantId), eq(businesses.id, businessId))).limit(1);
  if (!biz) return;
  await db.update(businesses)
    .set({ verifiedFacts: { ...biz.verifiedFacts, inspection }, lastVerifiedAt: new Date() })
    .where(and(eq(businesses.tenantId, tenantId), eq(businesses.id, businessId)));
}

export async function getTenantAiSettings(tenantId: string) {
  const [tenant] = await db.select({
    preferredProvider: tenants.preferredProvider, routingMode: tenants.routingMode,
    softAlertPct: tenants.softAlertPct,
  }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  return tenant ?? null;
}

export async function countAuditLogsSince(tenantId: string, action: string, since: Date): Promise<number> {
  const [{ total }] = await db.select({ total: count() }).from(auditLogs)
    .where(and(eq(auditLogs.tenantId, tenantId), eq(auditLogs.action, action), gte(auditLogs.createdAt, since)));
  return Number(total);
}

export async function getOfferingForSearchRun(tenantId: string, searchRunId: string | null) {
  if (!searchRunId) return null;
  const [run] = await db.select({ offeringId: searchRuns.offeringId }).from(searchRuns)
    .where(and(eq(searchRuns.tenantId, tenantId), eq(searchRuns.id, searchRunId))).limit(1);
  if (!run?.offeringId) return null;
  const [offering] = await db.select().from(offerings)
    .where(and(eq(offerings.tenantId, tenantId), eq(offerings.id, run.offeringId))).limit(1);
  return offering ?? null;
}

export async function findCachedArtifact(params: {
  tenantId: string; businessId: string; inputContentHash: string; promptVersion: string; artifactType: string;
}) {
  const [row] = await db.select().from(aiArtifacts)
    .where(and(
      eq(aiArtifacts.tenantId, params.tenantId),
      eq(aiArtifacts.businessId, params.businessId),
      eq(aiArtifacts.inputContentHash, params.inputContentHash),
      eq(aiArtifacts.promptVersion, params.promptVersion),
      // artifactType is an enum; cast through unknown to accept the string union from callers
      eq(aiArtifacts.artifactType, params.artifactType as never),
    ))
    .orderBy(desc(aiArtifacts.createdAt)).limit(1);
  return row ?? null;
}

export async function saveAiArtifact(params: {
  tenantId: string; searchRunId?: string | null; businessId: string; offeringId?: string | null;
  artifactType: 'business_audit' | 'outreach_script';
  modelProvider: 'gemini' | 'openai' | 'anthropic' | 'openrouter' | 'ollama';
  modelId: string; promptVersion: string; inputContentHash: string;
  outputJson: Record<string, unknown>;
}) {
  const [row] = await db.insert(aiArtifacts).values({
    tenantId: params.tenantId,
    searchRunId: params.searchRunId ?? null,
    businessId: params.businessId,
    offeringId: params.offeringId ?? null,
    artifactType: params.artifactType,
    modelProvider: params.modelProvider,
    modelId: params.modelId,
    promptVersion: params.promptVersion,
    inputContentHash: params.inputContentHash,
    outputJson: params.outputJson,
  }).returning();
  return row;
}

// --- Phase 3: market opportunity discovery (all tenant-scoped) ---

export async function listSearchRuns(tenantId: string, mode?: string) {
  return db.select().from(searchRuns)
    .where(mode
      ? and(eq(searchRuns.tenantId, tenantId), eq(searchRuns.mode, mode as never))
      : eq(searchRuns.tenantId, tenantId))
    .orderBy(desc(searchRuns.createdAt)).limit(50);
}

export async function getSearchRunMeta(tenantId: string, searchRunId: string) {
  const [run] = await db.select().from(searchRuns)
    .where(and(eq(searchRuns.tenantId, tenantId), eq(searchRuns.id, searchRunId))).limit(1);
  return run ?? null;
}

export async function getRunProspects(tenantId: string, searchRunId: string) {
  const rows = await db.select({
    businessId: businesses.id,
    displayName: businesses.displayName,
    websiteUrl: businesses.websiteUrl,
    phone: businesses.phoneE164,
    verifiedFacts: businesses.verifiedFacts,
    quickRevenueScore: leadScores.quickRevenueScore,
  })
    .from(leadScores)
    .innerJoin(businesses, eq(leadScores.businessId, businesses.id))
    .where(and(eq(leadScores.tenantId, tenantId), eq(leadScores.searchRunId, searchRunId)));
  return rows.map((r) => ({
    businessId: r.businessId,
    displayName: r.displayName,
    websiteUrl: r.websiteUrl,
    phone: r.phone,
    inspection: (r.verifiedFacts?.inspection as never) ?? null,
    quickRevenueScore: r.quickRevenueScore,
  }));
}

export async function saveMarketOpportunities(params: {
  tenantId: string; searchRunId: string;
  items: Array<{
    title: string; problemEvidence: Array<Record<string, unknown>>;
    proposedSolution: string; difficultyLevel: string; estCostRange: string;
    estPricing: string; estMrrPotential: string; rankScore: number;
    verifiedFacts: string[]; assumptions: string[]; missingInformation: string[];
  }>;
}) {
  if (params.items.length === 0) return [];
  return db.insert(marketOpportunities).values(params.items.map((i) => ({ tenantId: params.tenantId, searchRunId: params.searchRunId, ...i }))).returning();
}

export async function listMarketOpportunities(tenantId: string, searchRunId?: string) {
  return db.select().from(marketOpportunities)
    .where(searchRunId
      ? and(eq(marketOpportunities.tenantId, tenantId), eq(marketOpportunities.searchRunId, searchRunId))
      : eq(marketOpportunities.tenantId, tenantId))
    .orderBy(desc(marketOpportunities.rankScore), desc(marketOpportunities.createdAt)).limit(50);
}

// --- Phase 4: CRM sync state & human-in-the-loop approvals (all tenant-scoped) ---

export async function getCrmLeads(tenantId: string, searchRunId?: string) {
  const rows = await db.select({
    businessId: businesses.id,
    displayName: businesses.displayName,
    category: businesses.category,
    phone: businesses.phoneE164,
    websiteUrl: businesses.websiteUrl,
    doNotContact: businesses.doNotContact,
    quickRevenueScore: leadScores.quickRevenueScore,
    longTermScore: leadScores.longTermScore,
    scoreBreakdown: leadScores.scoreBreakdown,
    status: leadScores.status,
  })
    .from(leadScores)
    .innerJoin(businesses, eq(leadScores.businessId, businesses.id))
    .where(and(
      eq(leadScores.tenantId, tenantId),
      searchRunId ? eq(leadScores.searchRunId, searchRunId) : sql`true`,
    ))
    .orderBy(desc(leadScores.quickRevenueScore))
    .limit(500);
  const leads = [];
  for (const r of rows) {
    const [last] = await db.select({ createdAt: outreachLogs.createdAt }).from(outreachLogs)
      .where(eq(outreachLogs.businessId, r.businessId)).orderBy(desc(outreachLogs.createdAt)).limit(1);
    const reasons = (r.scoreBreakdown as { quickRevenueReasons?: string[] } | null)?.quickRevenueReasons;
    leads.push({
      ...r,
      topOpportunity: reasons?.[0] ?? '',
      lastContacted: last?.createdAt ? new Date(last.createdAt).toISOString().slice(0, 10) : '',
    });
  }
  return leads;
}

export async function createApprovalRequest(params: {
  tenantId: string; requestedBy: string; actionType: string; payloadSummary: Record<string, unknown>;
}) {
  const [row] = await db.insert(approvalRequests).values({
    tenantId: params.tenantId, requestedBy: params.requestedBy,
    actionType: params.actionType as never, payloadSummary: params.payloadSummary,
  }).returning();
  return row;
}

export async function listApprovals(tenantId: string) {
  return db.select().from(approvalRequests)
    .where(eq(approvalRequests.tenantId, tenantId))
    .orderBy(desc(approvalRequests.createdAt)).limit(50);
}

export async function getApproval(tenantId: string, approvalId: string) {
  const [row] = await db.select().from(approvalRequests)
    .where(and(eq(approvalRequests.tenantId, tenantId), eq(approvalRequests.id, approvalId))).limit(1);
  return row ?? null;
}

export async function updateApproval(params: {
  approvalId: string; status: string; reviewedBy?: string | null; payloadSummary?: Record<string, unknown>;
}) {
  const [row] = await db.update(approvalRequests).set({
    status: params.status as never,
    reviewedBy: params.reviewedBy ?? null,
    reviewedAt: params.reviewedBy ? new Date() : undefined,
    ...(params.payloadSummary ? { payloadSummary: params.payloadSummary } : {}),
  }).where(eq(approvalRequests.id, params.approvalId)).returning();
  return row ?? null;
}

export async function hasExecutedCrmApproval(tenantId: string, sheetId: string): Promise<boolean> {
  const rows = await db.select({ payloadSummary: approvalRequests.payloadSummary }).from(approvalRequests)
    .where(and(
      eq(approvalRequests.tenantId, tenantId),
      eq(approvalRequests.actionType, 'crm_sync'),
      eq(approvalRequests.status, 'executed'),
    ));
  return rows.some((r) => (r.payloadSummary as { sheetId?: string } | null)?.sheetId === sheetId);
}

export async function getCrmSyncStateMap(tenantId: string, sheetId: string): Promise<Map<string, string>> {
  const rows = await db.select({
    entityId: crmSyncState.entityId, lastSyncedHash: crmSyncState.lastSyncedHash,
  }).from(crmSyncState)
    .where(and(
      eq(crmSyncState.tenantId, tenantId),
      eq(crmSyncState.adapter, 'google_sheets'),
      eq(crmSyncState.externalSheetId, sheetId),
      eq(crmSyncState.entityType, 'business'),
    ));
  return new Map(rows.map((r) => [r.entityId, r.lastSyncedHash]));
}

export async function upsertCrmSyncState(params: {
  tenantId: string; sheetId: string; businessId: string; rowHash: string; direction: string;
}) {
  await db.insert(crmSyncState).values({
    tenantId: params.tenantId, adapter: 'google_sheets', externalSheetId: params.sheetId,
    entityType: 'business', entityId: params.businessId, rowKey: params.businessId,
    lastSyncedHash: params.rowHash, lastDirection: params.direction, syncedAt: new Date(),
  }).onConflictDoUpdate({
    target: [crmSyncState.tenantId, crmSyncState.adapter, crmSyncState.entityType, crmSyncState.entityId],
    set: { lastSyncedHash: params.rowHash, lastDirection: params.direction, syncedAt: new Date(), externalSheetId: params.sheetId },
  });
}

export async function listCrmSyncTargets() {
  const rows = await db.select({
    tenantId: crmSyncState.tenantId, externalSheetId: crmSyncState.externalSheetId,
  }).from(crmSyncState)
    .where(and(eq(crmSyncState.adapter, 'google_sheets'), eq(crmSyncState.entityType, 'business')));
  const seen = new Set<string>();
  return rows.filter((r) => {
    const k = `${r.tenantId}:${r.externalSheetId}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export async function applyPulledStatus(params: {
  tenantId: string; businessId: string; leadStatus?: 'new' | 'shortlisted' | 'archived'; doNotContact?: boolean;
}): Promise<boolean> {
  const [biz] = await db.select({ id: businesses.id }).from(businesses)
    .where(and(eq(businesses.tenantId, params.tenantId), eq(businesses.id, params.businessId))).limit(1);
  if (!biz) return false;
  if (params.leadStatus) {
    await db.update(leadScores).set({ status: params.leadStatus })
      .where(and(eq(leadScores.tenantId, params.tenantId), eq(leadScores.businessId, params.businessId)));
  }
  if (params.doNotContact !== undefined) {
    await db.update(businesses).set({ doNotContact: params.doNotContact })
      .where(eq(businesses.id, params.businessId));
  }
  return true;
}

// --- Phase 6: team access lifecycle, outreach operations, retention ---

export function hashInviteToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export async function createInvitation(params: { tenantId: string; createdBy: string; email: string; role: string }) {
  const email = params.email.trim().toLowerCase();
  const [existing] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  if (existing && existing.status === 'active') throw new Error('USER_ALREADY_ACTIVE');
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
  const invitation = await db.transaction(async (tx) => {
    let userId = existing?.id;
    if (!userId) {
      const [u] = await tx.insert(users).values({
        tenantId: params.tenantId, uid: `invite-pending-${hashInviteToken(rawToken).slice(0, 24)}`,
        email, role: params.role as never, status: 'invited',
      }).returning({ id: users.id });
      userId = u.id;
    } else {
      await tx.update(users).set({ role: params.role as never }).where(eq(users.id, userId));
    }
    const [inv] = await tx.insert(invitations).values({
      tenantId: params.tenantId, email, role: params.role as never,
      tokenHash: hashInviteToken(rawToken), expiresAt, createdBy: params.createdBy,
    }).returning();
    return inv;
  });
  return { invitation, rawToken };
}

export async function listInvitations(tenantId: string) {
  return db.select({
    id: invitations.id, email: invitations.email, role: invitations.role,
    expiresAt: invitations.expiresAt, acceptedAt: invitations.acceptedAt, createdAt: invitations.createdAt,
  }).from(invitations).where(eq(invitations.tenantId, tenantId)).orderBy(desc(invitations.createdAt)).limit(100);
}

export async function revokeInvitation(tenantId: string, invitationId: string): Promise<'revoked' | 'accepted' | 'not_found'> {
  const [inv] = await db.select().from(invitations)
    .where(and(eq(invitations.tenantId, tenantId), eq(invitations.id, invitationId))).limit(1);
  if (!inv) return 'not_found';
  if (inv.acceptedAt) return 'accepted';
  await db.transaction(async (tx) => {
    await tx.delete(invitations).where(eq(invitations.id, invitationId));
    // Remove the still-pending placeholder user so the resolver can't activate them.
    await tx.delete(users).where(and(eq(users.email, inv.email), eq(users.status, 'invited')));
  });
  return 'revoked';
}

/** Latest invitation for an email — resolver expiry gate (Phase 6). Null = none on file. */
export async function getLatestInvitation(tenantId: string, email: string) {
  const [inv] = await db.select().from(invitations)
    .where(and(eq(invitations.tenantId, tenantId), eq(invitations.email, email)))
    .orderBy(desc(invitations.createdAt)).limit(1);
  return inv ?? null;
}

export async function markInvitationAccepted(tenantId: string, email: string) {
  await db.update(invitations).set({ acceptedAt: new Date() })
    .where(and(eq(invitations.tenantId, tenantId), eq(invitations.email, email), isNull(invitations.acceptedAt)));
}

export async function listUsers(tenantId: string) {
  return db.select({
    id: users.id, email: users.email, displayName: users.displayName,
    role: users.role, status: users.status, lastLoginAt: users.lastLoginAt, createdAt: users.createdAt,
  }).from(users).where(eq(users.tenantId, tenantId)).orderBy(desc(users.createdAt)).limit(200);
}

export async function getUserById(tenantId: string, userId: string) {
  const [u] = await db.select().from(users)
    .where(and(eq(users.tenantId, tenantId), eq(users.id, userId))).limit(1);
  return u ?? null;
}

export async function countActiveOwners(tenantId: string): Promise<number> {
  const [{ total }] = await db.select({ total: count() }).from(users)
    .where(and(eq(users.tenantId, tenantId), eq(users.role, 'owner'), eq(users.status, 'active')));
  return Number(total);
}

export async function updateUserAccess(userId: string, patch: { role?: string; status?: string }) {
  const [row] = await db.update(users).set({
    ...(patch.role ? { role: patch.role as never } : {}),
    ...(patch.status ? { status: patch.status as never } : {}),
  }).where(eq(users.id, userId)).returning({
    id: users.id, email: users.email, role: users.role, status: users.status,
  });
  return row ?? null;
}

export async function createOutreachLog(params: {
  tenantId: string; businessId: string; userId: string;
  channel: string; status: string; notes: string;
  objectionTag?: string | null; nextFollowUpAt?: Date | null;
}) {
  const [row] = await db.insert(outreachLogs).values({
    tenantId: params.tenantId, businessId: params.businessId,
    channel: params.channel as never, status: params.status as never,
    notes: params.notes, objectionTag: params.objectionTag ?? null,
    nextFollowUpAt: params.nextFollowUpAt ?? null, approvedBy: params.userId,
  }).returning();
  return row;
}

export async function listOutreachForBusiness(tenantId: string, businessId: string) {
  return db.select().from(outreachLogs)
    .where(and(eq(outreachLogs.tenantId, tenantId), eq(outreachLogs.businessId, businessId)))
    .orderBy(desc(outreachLogs.createdAt)).limit(100);
}

const TERMINAL_OUTREACH = ['converted', 'closed_lost', 'do_not_contact'] as const;

export async function listFollowUpsDue(tenantId: string, now: Date) {
  const rows = await db.select({
    id: outreachLogs.id, businessId: outreachLogs.businessId, channel: outreachLogs.channel,
    status: outreachLogs.status, notes: outreachLogs.notes, nextFollowUpAt: outreachLogs.nextFollowUpAt,
    businessName: businesses.displayName,
  }).from(outreachLogs)
    .innerJoin(businesses, eq(outreachLogs.businessId, businesses.id))
    .where(and(
      eq(outreachLogs.tenantId, tenantId),
      isNotNull(outreachLogs.nextFollowUpAt),
      lte(outreachLogs.nextFollowUpAt, now),
    ))
    .orderBy(asc(outreachLogs.nextFollowUpAt)).limit(100);
  return rows.filter((r) => !(TERMINAL_OUTREACH as readonly string[]).includes(r.status));
}

/** Cutoff for the retention sweep: rows verified before this and never re-verified expire. */
export function computeRetentionCutoff(retentionDays: number, now: Date = new Date()): Date {
  return new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
}

export async function sweepRetention(tenantId: string, retentionDays: number): Promise<number> {
  const now = new Date();
  const cutoff = computeRetentionCutoff(retentionDays, now);
  const deleted = await db.delete(businesses)
    .where(and(
      eq(businesses.tenantId, tenantId),
      or(
        and(isNotNull(businesses.retentionExpiresAt), lt(businesses.retentionExpiresAt, now)),
        and(isNull(businesses.retentionExpiresAt), lt(businesses.lastVerifiedAt, cutoff)),
      ),
    ))
    .returning({ id: businesses.id });
  return deleted.length;
}

export async function getLatestArtifacts(tenantId: string, businessId: string) {
  return db.select().from(aiArtifacts)
    .where(and(eq(aiArtifacts.tenantId, tenantId), eq(aiArtifacts.businessId, businessId)))
    .orderBy(desc(aiArtifacts.createdAt)).limit(10);
}

