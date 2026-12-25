import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { eq } from 'drizzle-orm';
import { createServer as createViteServer } from 'vite';

import { getServerEnv, getProviderAvailability } from './server/config/env.ts';
import { requireAuth, requirePermission, type AuthRequest } from './src/middleware/auth.ts';
import { getWorkspaceOverview, recordAuditLog } from './src/db/repository.ts';
import { db } from './src/db/index.ts';
import { offerings, searchPresets, tenants } from './src/db/schema.ts';
import {
  createInvitationSchema,
  createOfferingSchema,
  createOutreachLogSchema,
  createSearchPresetSchema,
  updateBudgetSchema,
  updateUserSchema,
} from './src/shared/schemas.ts';
import { listProviderMetadata } from './server/services/ai/router.ts';
import { listDataSourceMetadata } from './server/services/sources/registry.ts';
import { OverpassDataSource } from './server/services/sources/overpass.ts';
import { deduplicateProspects } from './server/services/dedupe/jaroWinkler.ts';
import { calculateLeadScores } from './server/services/scoring/leadScorer.ts';
import {
  createSearchRun,
  saveDiscoveryResults,
  getScoredLeads,
  getBusinessForTenant,
  getLatestArtifacts,
  mergeBusinessInspection,
} from './src/db/repository.ts';
import { inspectWebsite } from './server/services/scraper/inspector.ts';
import { generateLeadAudit } from './server/services/ai/auditGenerator.ts';
import { analyzeMarket } from './server/services/market/opportunitySynthesizer.ts';
import {
  getRunProspects, getSearchRunMeta, listMarketOpportunities, listSearchRuns,
  applyPulledStatus, countActiveOwners, createInvitation, createOutreachLog,
  getUserById, hasExecutedCrmApproval, listApprovals, listFollowUpsDue,
  listInvitations, listOutreachForBusiness, listUsers, revokeInvitation,
  sweepRetention, updateUserAccess,
} from './src/db/repository.ts';
import { previewSheetSync, pullSheetUpdates, startSheetsPoller } from './server/services/crm/googleSheets.ts';
import {
  approveAndExecuteCrmSync, rejectApproval, requestCrmSyncApproval,
} from './server/services/approvals/gatekeeper.ts';
import { sendSafeSummary } from './server/services/notifications/telegram.ts';

function googleTokenFrom(req: Request): string | undefined {
  const h = req.header('x-google-access-token');
  return h && h.length > 20 ? h : undefined; // never logged/stored
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const env = getServerEnv();
const app = express();

app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '256kb' }));

// Baseline security headers compatible with Vite dev and Firebase popup authentication (Phase 5)
const isProd = env.NODE_ENV === 'production';
const CSP = [
  "default-src 'self'",
  isProd ? "script-src 'self'" : "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self' https://*.googleapis.com https://*.firebaseapp.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com wss://*.firebaseio.com" + (isProd ? '' : ' ws://localhost:* http://localhost:*'),
  "frame-src https://*.firebaseapp.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');
app.use((req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader('Content-Security-Policy', CSP);
  if (isProd && req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

// Bounded in-memory rate limiters (per IP). General /api/*: 120/min.
// Expensive AI routes get a stricter 15/min bucket (Phase 5).
function makeRateLimiter(maxRequests: number, windowMs = 60_000) {
  const bucket = new Map<string, { count: number; resetAt: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip || 'unknown';
    const now = Date.now();
    const entry = bucket.get(key);
    if (!entry || now > entry.resetAt) {
      if (bucket.size > 5000) bucket.clear();
      bucket.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    entry.count += 1;
    if (entry.count > maxRequests) {
      res.status(429).json({ error: 'Too many requests. Please slow down and try again.' });
      return;
    }
    next();
  };
}
app.use('/api', makeRateLimiter(120));
const expensiveRateLimiter = makeRateLimiter(15);

// Public minimal liveness endpoint (never exposes secrets, DB status, or internal details)
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', phase: '5-hardening' });
});

// Authenticated workspace overview
app.get(
  '/api/workspace/overview',
  requireAuth,
  requirePermission('workspace:read'),
  async (req: AuthRequest, res: Response) => {
    try {
      const user = req.workspaceUser!;
      const overview = await getWorkspaceOverview(user.tenantId);
      if (!overview) {
        res.status(404).json({ error: 'Workspace not found.' });
        return;
      }

      res.json({
        user: {
          id: user.id,
          email: user.email,
          displayName: user.displayName,
          role: user.role,
          mfaVerifiedAt: user.mfaVerifiedAt,
        },
        ...overview,
        aiProviders: listProviderMetadata(),
        providerReadiness: getProviderAvailability(),
        dataSources: listDataSourceMetadata(),
      });
    } catch (error) {
      console.error('[API] GET /api/workspace/overview failed:', error);
      res.status(500).json({ error: 'Unable to load workspace overview.' });
    }
  },
);

// Update spend cap & AI routing policy (Owner only; raising above $0 requires explicit unlock confirmation)
app.patch(
  '/api/workspace/budget',
  requireAuth,
  requirePermission('workspace:manage_budget'),
  async (req: AuthRequest, res: Response) => {
    const parsed = updateBudgetSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid budget settings.',
        details: parsed.error.issues.map((i) => i.message),
      });
      return;
    }

    const input = parsed.data;
    const paidCallsUnlocked = input.monthlyAiBudgetMicros > 0 && input.confirmPaidUnlock;
    if (input.monthlyAiBudgetMicros > 0 && !input.confirmPaidUnlock) {
      res.status(400).json({
        error: 'Explicit confirmation is required before raising the monthly spend cap above $0.',
      });
      return;
    }

    try {
      const user = req.workspaceUser!;
      const [updated] = await db
        .update(tenants)
        .set({
          monthlyAiBudgetMicros: input.monthlyAiBudgetMicros,
          dailyAiBudgetMicros: input.dailyAiBudgetMicros,
          softAlertPct: input.softAlertPct,
          paidCallsUnlocked,
          routingMode: input.routingMode,
          preferredProvider: input.preferredProvider,
          updatedAt: new Date(),
        })
        .where(eq(tenants.id, user.tenantId))
        .returning({
          monthlyAiBudgetMicros: tenants.monthlyAiBudgetMicros,
          dailyAiBudgetMicros: tenants.dailyAiBudgetMicros,
          softAlertPct: tenants.softAlertPct,
          paidCallsUnlocked: tenants.paidCallsUnlocked,
          routingMode: tenants.routingMode,
          preferredProvider: tenants.preferredProvider,
        });

      await recordAuditLog({
        tenantId: user.tenantId,
        userId: user.id,
        action: 'budget.updated',
        resourceType: 'tenant',
        resourceId: user.tenantId,
        ip: req.ip,
        metadata: {
          monthlyAiBudgetMicros: input.monthlyAiBudgetMicros,
          dailyAiBudgetMicros: input.dailyAiBudgetMicros,
          paidCallsUnlocked,
          routingMode: input.routingMode,
          preferredProvider: input.preferredProvider,
        },
      });

      res.json({ tenant: updated });
    } catch (error) {
      console.error('[API] PATCH /api/workspace/budget failed:', error);
      res.status(500).json({ error: 'Unable to update budget settings.' });
    }
  },
);

// Create a Mode 1 Offering
app.post(
  '/api/workspace/offerings',
  requireAuth,
  requirePermission('offerings:manage'),
  async (req: AuthRequest, res: Response) => {
    const parsed = createOfferingSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid offering details.',
        details: parsed.error.issues.map((i) => i.message),
      });
      return;
    }

    try {
      const user = req.workspaceUser!;
      const [created] = await db
        .insert(offerings)
        .values({
          tenantId: user.tenantId,
          name: parsed.data.name,
          description: parsed.data.description,
          targetCategory: parsed.data.targetCategory,
          priceRangeLabel: parsed.data.priceRangeLabel,
          targetPainPoints: parsed.data.targetPainPoints,
          idealCustomerSignals: parsed.data.idealCustomerSignals,
          isActive: true,
        })
        .returning();

      await recordAuditLog({
        tenantId: user.tenantId,
        userId: user.id,
        action: 'offering.created',
        resourceType: 'offering',
        resourceId: created.id,
        ip: req.ip,
        metadata: { targetCategory: created.targetCategory },
      });

      res.status(201).json({ offering: created });
    } catch (error) {
      console.error('[API] POST /api/workspace/offerings failed:', error);
      res.status(500).json({ error: 'Unable to save offering.' });
    }
  },
);

// Create a Location & Category Search Preset
app.post(
  '/api/workspace/presets',
  requireAuth,
  requirePermission('workspace:manage_settings'),
  async (req: AuthRequest, res: Response) => {
    const parsed = createSearchPresetSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid search preset details.',
        details: parsed.error.issues.map((i) => i.message),
      });
      return;
    }

    try {
      const user = req.workspaceUser!;
      const [created] = await db
        .insert(searchPresets)
        .values({
          tenantId: user.tenantId,
          name: parsed.data.name,
          city: parsed.data.city,
          region: parsed.data.region,
          countryCode: parsed.data.countryCode.toUpperCase(),
          categoryKey: parsed.data.categoryKey,
          sourceAdapter: parsed.data.sourceAdapter,
          isDefault: parsed.data.isDefault,
        })
        .returning();

      await recordAuditLog({
        tenantId: user.tenantId,
        userId: user.id,
        action: 'search_preset.created',
        resourceType: 'search_preset',
        resourceId: created.id,
        ip: req.ip,
        metadata: { city: created.city, region: created.region, sourceAdapter: created.sourceAdapter },
      });

      res.status(201).json({ preset: created });
    } catch (error) {
      console.error('[API] POST /api/workspace/presets failed:', error);
      res.status(500).json({ error: 'Unable to save search preset.' });
    }
  },
);

/** Shared Overpass → dedupe → score → persist pipeline (Mode 1 & Mode 2 runs). */
async function runDiscoveryPipeline(user: { id: string; tenantId: string }, input: {
  city: string; region?: string; countryCode?: string; categoryKey: string;
  limit?: number; offeringId?: string; mode: 'sales_intel' | 'market_discovery'; ip?: string;
}) {
  const { city, region = '', countryCode = 'IN', categoryKey, limit = 50, offeringId, mode } = input;
  const run = await createSearchRun({
    tenantId: user.tenantId, userId: user.id, mode, city, region, countryCode, categoryKey, offeringId,
  });
  const rawDiscovered = await new OverpassDataSource().search({
    city, region, countryCode, categoryKey, limit: Number(limit) || 50,
  });
  const deduped = deduplicateProspects(rawDiscovered);
  const savedCount = await saveDiscoveryResults({
    tenantId: user.tenantId,
    searchRunId: run.id,
    items: deduped.map((prospect) => ({ dedupe: prospect, score: calculateLeadScores(prospect) })),
  });
  await recordAuditLog({
    tenantId: user.tenantId, userId: user.id, action: 'discovery_run.completed',
    resourceType: 'search_run', resourceId: run.id, ip: input.ip,
    metadata: { city, categoryKey, mode, rawCount: rawDiscovered.length, dedupedCount: deduped.length, savedCount },
  });
  const leads = await getScoredLeads(user.tenantId, run.id);
  return { run, leads, rawCount: rawDiscovered.length, dedupedCount: deduped.length, savedCount };
}

// Trigger live business discovery run via OpenStreetMap Overpass API + Deduplication + Deterministic Scoring
app.post(
  '/api/discovery/run',
  requireAuth,
  requirePermission('workspace:read'),
  async (req: AuthRequest, res: Response) => {
    try {
      const user = req.workspaceUser!;
      const { city, region, countryCode = 'IN', categoryKey, limit = 50, offeringId } = req.body;
      if (!city || !categoryKey) {
        res.status(400).json({ error: 'City and categoryKey are required parameters.' });
        return;
      }
      const out = await runDiscoveryPipeline(user, { city, region, countryCode, categoryKey, limit, offeringId, mode: 'sales_intel', ip: req.ip });
      res.status(201).json({
        searchRunId: out.run.id, city, categoryKey,
        rawDiscoveredCount: out.rawCount, dedupedCount: out.dedupedCount, savedCount: out.savedCount, leads: out.leads,
      });
    } catch (error) {
      console.error('[API] POST /api/discovery/run failed:', error);
      res.status(500).json({ error: 'Failed to run business discovery job.' });
    }
  },
);

// Get Scored Leads for Workspace / Search Run
app.get(
  '/api/discovery/leads',
  requireAuth,
  requirePermission('workspace:read'),
  async (req: AuthRequest, res: Response) => {
    try {
      const user = req.workspaceUser!;
      const searchRunId = req.query.searchRunId as string | undefined;

      const leads = await getScoredLeads(user.tenantId, searchRunId);
      res.json({ leads });
    } catch (error) {
      console.error('[API] GET /api/discovery/leads failed:', error);
      res.status(500).json({ error: 'Failed to load scored leads.' });
    }
  },
);

// Phase 2: deterministic website inspection only (no AI spend)
app.post(
  '/api/discovery/leads/:businessId/inspect',
  requireAuth,
  requirePermission('audits:generate'),
  async (req: AuthRequest, res: Response) => {
    try {
      const user = req.workspaceUser!;
      const businessId = req.params.businessId;
      const found = await getBusinessForTenant(user.tenantId, businessId);
      if (!found) { res.status(404).json({ error: 'Lead not found.' }); return; }
      const inspection = await inspectWebsite(found.business.websiteUrl);
      await mergeBusinessInspection(user.tenantId, businessId, inspection as unknown as Record<string, unknown>);
      await recordAuditLog({
        tenantId: user.tenantId, userId: user.id, action: 'lead.inspected',
        resourceType: 'business', resourceId: businessId, ip: req.ip,
        metadata: { reachable: inspection.reachable, httpStatus: inspection.httpStatus ?? null },
      });
      res.json({ businessId, inspection });
    } catch (error) {
      console.error('[API] POST inspect failed:', error);
      res.status(500).json({ error: 'Website inspection failed.' });
    }
  },
);

// Phase 2: evidence-backed AI audit (+ outreach). Always 200 with inspection facts;
// aiBlocked explains when AI was $0-gated/unavailable (facts-only fallback).
app.post(
  '/api/discovery/leads/:businessId/audit',
  expensiveRateLimiter,
  requireAuth,
  requirePermission('audits:generate'),
  async (req: AuthRequest, res: Response) => {
    try {
      const user = req!.workspaceUser!;
      const businessId = req.params.businessId;
      const outcome = await generateLeadAudit({
        tenantId: user.tenantId, userId: user.id, businessId, includeOutreach: true,
      });
      if (!outcome) { res.status(404).json({ error: 'Lead not found.' }); return; }
      await recordAuditLog({
        tenantId: user.tenantId, userId: user.id, action: 'lead.audit_generated',
        resourceType: 'business', resourceId: businessId, ip: req.ip,
        metadata: {
          aiBlocked: outcome.audit.blockedReason ?? null,
          outreachBlocked: outcome.outreach?.blockedReason ?? null,
          provider: outcome.audit.artifact?.modelProvider ?? null,
        },
      });
      res.json({
        business: { id: outcome.business.id, name: outcome.business.displayName },
        inspection: outcome.inspection,
        audit: outcome.audit.artifact?.outputJson ?? outcome.audit.result?.output ?? null,
        outreach: outcome.outreach?.artifact?.outputJson ?? outcome.outreach?.result?.output ?? null,
        aiBlocked: outcome.outreach?.blockedReason ?? outcome.audit.blockedReason ?? null,
        cached: Boolean(outcome.audit.cached),
      });
    } catch (error) {
      console.error('[API] POST audit failed:', error);
      res.status(500).json({ error: 'Audit generation failed.' });
    }
  },
);

app.get(
  '/api/discovery/leads/:businessId/artifacts',
  requireAuth,
  requirePermission('audits:generate'),
  async (req: AuthRequest, res: Response) => {
    try {
      const user = req.workspaceUser!;
      const artifacts = await getLatestArtifacts(user.tenantId, req.params.businessId);
      res.json({ artifacts });
    } catch (error) {
      console.error('[API] GET artifacts failed:', error);
      res.status(500).json({ error: 'Failed to load artifacts.' });
    }
  },
);

// --- Phase 3: Market Opportunity Discovery (Mode 2) ---

app.get(
  '/api/market/runs',
  requireAuth,
  requirePermission('workspace:read'),
  async (req: AuthRequest, res: Response) => {
    try {
      const user = req.workspaceUser!;
      const runs = await listSearchRuns(user.tenantId, 'market_discovery');
      res.json({ runs });
    } catch (error) {
      console.error('[API] GET /api/market/runs failed:', error);
      res.status(500).json({ error: 'Failed to load market runs.' });
    }
  },
);

app.get(
  '/api/market/opportunities',
  requireAuth,
  requirePermission('workspace:read'),
  async (req: AuthRequest, res: Response) => {
    try {
      const user = req.workspaceUser!;
      const opportunities = await listMarketOpportunities(user.tenantId, req.query.searchRunId as string | undefined);
      res.json({ opportunities });
    } catch (error) {
      console.error('[API] GET /api/market/opportunities failed:', error);
      res.status(500).json({ error: 'Failed to load market opportunities.' });
    }
  },
);

// Analyze a market: existing run (by searchRunId) or a fresh market_discovery run.
// Inspects un-inspected prospects (cap 25 new), aggregates gaps deterministically,
// then synthesizes opportunities if AI budget/local provider allows. Always returns the aggregate.
app.post(
  '/api/market/analyze',
  expensiveRateLimiter,
  requireAuth,
  requirePermission('searches:run'),
  async (req: AuthRequest, res: Response) => {
    try {
      const user = req.workspaceUser!;
      const { searchRunId, city, region = '', countryCode = 'IN', categoryKey, limit = 50 } = req.body ?? {};
      let runId: string = searchRunId;
      let runMeta = searchRunId ? await getSearchRunMeta(user.tenantId, searchRunId) : null;
      if (!runMeta) {
        if (searchRunId) { res.status(404).json({ error: 'Search run not found.' }); return; }
        if (!city || !categoryKey) { res.status(400).json({ error: 'Provide searchRunId, or city + categoryKey for a new market run.' }); return; }
        const out = await runDiscoveryPipeline(user, { city, region, countryCode, categoryKey, limit, mode: 'market_discovery', ip: req.ip });
        runId = out.run.id;
        runMeta = out.run;
      }

      let prospects = await getRunProspects(user.tenantId, runId);
      // Inspect prospects that have never been inspected (bounded).
      let toInspect = prospects.filter((p) => !p.inspection && p.websiteUrl).slice(0, 25);
      for (const p of toInspect) {
        const inspection = await inspectWebsite(p.websiteUrl);
        await mergeBusinessInspection(user.tenantId, p.businessId, inspection as unknown as Record<string, unknown>);
      }
      if (toInspect.length > 0) prospects = await getRunProspects(user.tenantId, runId);
      if (prospects.length === 0) { res.status(400).json({ error: 'No prospects found for this run.' }); return; }

      const result = await analyzeMarket({
        tenantId: user.tenantId, userId: user.id, searchRunId: runId,
        runMeta: { category: runMeta.category, locationQuery: runMeta.locationQuery },
        prospects,
      });

      await recordAuditLog({
        tenantId: user.tenantId, userId: user.id, action: 'market.analysed',
        resourceType: 'search_run', resourceId: runId, ip: req.ip,
        metadata: {
          total: result.aggregate.total, inspected: result.aggregate.inspectedCount,
          opportunities: result.opportunities.length, aiBlocked: result.aiBlocked ?? null,
        },
      });

      res.json({
        searchRunId: runId,
        category: runMeta.category,
        locationQuery: runMeta.locationQuery,
        aggregate: result.aggregate,
        opportunities: result.opportunities,
        aiBlocked: result.aiBlocked ?? null,
        insufficientSample: result.insufficientSample,
      });
    } catch (error) {
      console.error('[API] POST /api/market/analyze failed:', error);
      res.status(500).json({ error: 'Market analysis failed.' });
    }
  },
);

// --- Phase 4: Google Sheets CRM + human-in-the-loop gatekeeper ---

app.post('/api/crm/sync/preview', requireAuth, requirePermission('crm:sync'), async (req: AuthRequest, res: Response) => {
  try {
    const user = req.workspaceUser!;
    const { sheetId, sheetName, searchRunId } = req.body ?? {};
    if (!sheetId) { res.status(400).json({ error: 'sheetId is required.' }); return; }
    const preview = await previewSheetSync({ tenantId: user.tenantId, sheetId, sheetName, searchRunId, bearerToken: googleTokenFrom(req) });
    res.json({ preview });
  } catch (error) {
    console.error('[API] CRM preview failed:', error instanceof Error ? error.message : error);
    res.status(502).json({ error: 'CRM preview failed. Check sheet access/credentials.' });
  }
});

// Creating a request NEVER writes to Sheets — a reviewer must approve+execute.
app.post('/api/crm/sync/request', requireAuth, requirePermission('crm:sync'), async (req: AuthRequest, res: Response) => {
  try {
    const user = req.workspaceUser!;
    const { sheetId, sheetName, searchRunId } = req.body ?? {};
    if (!sheetId) { res.status(400).json({ error: 'sheetId is required.' }); return; }
    const preview = await previewSheetSync({ tenantId: user.tenantId, sheetId, sheetName, searchRunId, bearerToken: googleTokenFrom(req) });
    const approval = await requestCrmSyncApproval({
      tenantId: user.tenantId, requestedBy: user.id, sheetId, sheetName, searchRunId,
      previewCounts: { creates: preview.creates, updates: preview.updates, skips: preview.skips, conflicts: preview.conflicts },
    });
    await recordAuditLog({
      tenantId: user.tenantId, userId: user.id, action: 'crm_sync.requested',
      resourceType: 'approval', resourceId: approval.id, ip: req.ip,
      metadata: { creates: preview.creates, updates: preview.updates },
    });
    res.status(201).json({ approval, preview });
  } catch (error) {
    console.error('[API] CRM sync request failed:', error instanceof Error ? error.message : error);
    res.status(502).json({ error: 'Could not prepare CRM sync. Check sheet access/credentials.' });
  }
});

app.get('/api/crm/approvals', requireAuth, requirePermission('crm:sync'), async (req: AuthRequest, res: Response) => {
  try {
    const user = req.workspaceUser!;
    res.json({ approvals: await listApprovals(user.tenantId) });
  } catch (error) {
    console.error('[API] list approvals failed:', error);
    res.status(500).json({ error: 'Failed to load approvals.' });
  }
});

app.post('/api/crm/approvals/:approvalId/approve', requireAuth, requirePermission('approvals:review'), async (req: AuthRequest, res: Response) => {
  try {
    const user = req.workspaceUser!;
    const out = await approveAndExecuteCrmSync({
      tenantId: user.tenantId, approvalId: req.params.approvalId,
      reviewedBy: user.id, bearerToken: googleTokenFrom(req),
    });
    if (!out) { res.status(404).json({ error: 'Approval not found.' }); return; }
    await recordAuditLog({
      tenantId: user.tenantId, userId: user.id, action: 'crm_sync.executed',
      resourceType: 'approval', resourceId: req.params.approvalId, ip: req.ip,
      metadata: { writtenRows: out.result?.writtenRows ?? null, alreadyExecuted: out.alreadyExecuted },
    });
    res.json({ approval: out.approval, result: out.result });
  } catch (error) {
    console.error('[API] CRM approve failed:', error instanceof Error ? error.message : error);
    res.status(502).json({ error: error instanceof Error ? error.message : 'CRM sync execution failed.' });
  }
});

app.post('/api/crm/approvals/:approvalId/reject', requireAuth, requirePermission('approvals:review'), async (req: AuthRequest, res: Response) => {
  try {
    const user = req.workspaceUser!;
    const approval = await rejectApproval({ tenantId: user.tenantId, approvalId: req.params.approvalId, reviewedBy: user.id });
    if (!approval) { res.status(404).json({ error: 'Approval not found.' }); return; }
    res.json({ approval });
  } catch (error) {
    console.error('[API] CRM reject failed:', error);
    res.status(500).json({ error: 'Failed to reject approval.' });
  }
});

// Pull is allowed only for sheets with a previously executed (approved) push.
app.post('/api/crm/sync/pull', requireAuth, requirePermission('crm:sync'), async (req: AuthRequest, res: Response) => {
  try {
    const user = req.workspaceUser!;
    const { sheetId, sheetName } = req.body ?? {};
    if (!sheetId) { res.status(400).json({ error: 'sheetId is required.' }); return; }
    if (!(await hasExecutedCrmApproval(user.tenantId, sheetId))) {
      res.status(403).json({ error: 'This sheet has no approved sync yet. Request and approve a sync first.' });
      return;
    }
    const result = await pullSheetUpdates({ tenantId: user.tenantId, sheetId, sheetName, bearerToken: googleTokenFrom(req) });
    if (result.updatedLeads > 0) {
      await sendSafeSummary({ eventType: 'job_completed', summaryText: `CRM pull applied ${result.updatedLeads} sheet status update(s).` });
    }
    await recordAuditLog({
      tenantId: user.tenantId, userId: user.id, action: 'crm_sync.pulled',
      resourceType: 'google_sheet', resourceId: sheetId, ip: req.ip,
      metadata: { updatedLeads: result.updatedLeads, conflicts: result.conflicts },
    });
    res.json({ result });
  } catch (error) {
    console.error('[API] CRM pull failed:', error instanceof Error ? error.message : error);
    res.status(502).json({ error: 'CRM pull failed. Check sheet access/credentials.' });
  }
});

// --- Phase 6: team access lifecycle ---

app.post('/api/workspace/invitations', requireAuth, requirePermission('workspace:manage_invites'), async (req: AuthRequest, res: Response) => {
  const parsed = createInvitationSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid invitation.', details: parsed.error.issues.map((i) => i.message) }); return; }
  try {
    const user = req.workspaceUser!;
    const { invitation, rawToken } = await createInvitation({
      tenantId: user.tenantId, createdBy: user.id, email: parsed.data.email, role: parsed.data.role,
    });
    await recordAuditLog({
      tenantId: user.tenantId, userId: user.id, action: 'invitation.created',
      resourceType: 'invitation', resourceId: invitation.id, ip: req.ip,
      metadata: { email: parsed.data.email, role: parsed.data.role },
    });
    // Raw token returned exactly once; only its SHA-256 hash is stored.
    res.status(201).json({ invitation: { id: invitation.id, email: invitation.email, role: invitation.role, expiresAt: invitation.expiresAt }, token: rawToken });
  } catch (error) {
    if (error instanceof Error && error.message === 'USER_ALREADY_ACTIVE') { res.status(409).json({ error: 'That email already has an active account.' }); return; }
    console.error('[API] create invitation failed:', error);
    res.status(500).json({ error: 'Could not create invitation.' });
  }
});

app.get('/api/workspace/invitations', requireAuth, requirePermission('workspace:manage_invites'), async (req: AuthRequest, res: Response) => {
  try {
    const user = req.workspaceUser!;
    res.json({ invitations: await listInvitations(user.tenantId) });
  } catch (error) {
    console.error('[API] list invitations failed:', error);
    res.status(500).json({ error: 'Failed to load invitations.' });
  }
});

app.delete('/api/workspace/invitations/:invitationId', requireAuth, requirePermission('workspace:manage_invites'), async (req: AuthRequest, res: Response) => {
  try {
    const user = req.workspaceUser!;
    const result = await revokeInvitation(user.tenantId, req.params.invitationId);
    if (result === 'not_found') { res.status(404).json({ error: 'Invitation not found.' }); return; }
    if (result === 'accepted') { res.status(409).json({ error: 'Invitation already accepted; manage the user instead.' }); return; }
    await recordAuditLog({
      tenantId: user.tenantId, userId: user.id, action: 'invitation.revoked',
      resourceType: 'invitation', resourceId: req.params.invitationId, ip: req.ip, metadata: {},
    });
    res.json({ revoked: true });
  } catch (error) {
    console.error('[API] revoke invitation failed:', error);
    res.status(500).json({ error: 'Could not revoke invitation.' });
  }
});

app.get('/api/workspace/users', requireAuth, requirePermission('workspace:manage_invites'), async (req: AuthRequest, res: Response) => {
  try {
    const user = req.workspaceUser!;
    res.json({ users: await listUsers(user.tenantId) });
  } catch (error) {
    console.error('[API] list users failed:', error);
    res.status(500).json({ error: 'Failed to load users.' });
  }
});

app.patch('/api/workspace/users/:userId', requireAuth, requirePermission('workspace:manage_invites'), async (req: AuthRequest, res: Response) => {
  const parsed = updateUserSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid user update.', details: parsed.error.issues.map((i) => i.message) }); return; }
  try {
    const user = req.workspaceUser!;
    const targetId = req.params.userId;
    if (targetId === user.id) { res.status(400).json({ error: 'You cannot change your own role/status.' }); return; }
    const target = await getUserById(user.tenantId, targetId);
    if (!target) { res.status(404).json({ error: 'User not found.' }); return; }
    const demotesOwner = target.role === 'owner' && target.status === 'active'
      && ((parsed.data.role && parsed.data.role !== 'owner') || (parsed.data.status && parsed.data.status !== 'active'));
    if (demotesOwner && (await countActiveOwners(user.tenantId)) <= 1) {
      res.status(400).json({ error: 'Cannot demote/suspend the last active owner.' }); return;
    }
    const updated = await updateUserAccess(targetId, parsed.data);
    await recordAuditLog({
      tenantId: user.tenantId, userId: user.id, action: 'user.access_updated',
      resourceType: 'user', resourceId: targetId, ip: req.ip, metadata: { ...parsed.data },
    });
    res.json({ user: updated });
  } catch (error) {
    console.error('[API] update user failed:', error);
    res.status(500).json({ error: 'Could not update user.' });
  }
});

// --- Phase 6: outreach operations ---

app.post('/api/outreach/:businessId/logs', requireAuth, requirePermission('outreach:log'), async (req: AuthRequest, res: Response) => {
  const parsed = createOutreachLogSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid outreach log.', details: parsed.error.issues.map((i) => i.message) }); return; }
  try {
    const user = req.workspaceUser!;
    const businessId = req.params.businessId;
    const found = await getBusinessForTenant(user.tenantId, businessId);
    if (!found) { res.status(404).json({ error: 'Business not found.' }); return; }
    const nextFollowUpAt = parsed.data.nextFollowUpAt ? new Date(parsed.data.nextFollowUpAt) : null;
    const log = await createOutreachLog({
      tenantId: user.tenantId, businessId, userId: user.id,
      channel: parsed.data.channel, status: parsed.data.status, notes: parsed.data.notes,
      objectionTag: parsed.data.objectionTag ?? null, nextFollowUpAt,
    });
    // Keep lead/CRM state coherent with manual outreach outcomes.
    if (parsed.data.status === 'do_not_contact') {
      await applyPulledStatus({ tenantId: user.tenantId, businessId, leadStatus: 'archived', doNotContact: true });
    } else if (['sent', 'replied', 'converted'].includes(parsed.data.status)) {
      await applyPulledStatus({ tenantId: user.tenantId, businessId, leadStatus: 'shortlisted', doNotContact: false });
    }
    if (nextFollowUpAt && nextFollowUpAt.getTime() - Date.now() <= 24 * 60 * 60 * 1000) {
      await sendSafeSummary({ eventType: 'follow_up_due', summaryText: `Follow-up due soon for a logged outreach (status ${parsed.data.status}).` });
    }
    await recordAuditLog({
      tenantId: user.tenantId, userId: user.id, action: 'outreach.logged',
      resourceType: 'business', resourceId: businessId, ip: req.ip,
      metadata: { channel: parsed.data.channel, status: parsed.data.status },
    });
    res.status(201).json({ log });
  } catch (error) {
    console.error('[API] create outreach log failed:', error);
    res.status(500).json({ error: 'Could not save outreach log.' });
  }
});

app.get('/api/outreach/:businessId/logs', requireAuth, requirePermission('outreach:log'), async (req: AuthRequest, res: Response) => {
  try {
    const user = req.workspaceUser!;
    res.json({ logs: await listOutreachForBusiness(user.tenantId, req.params.businessId) });
  } catch (error) {
    console.error('[API] list outreach logs failed:', error);
    res.status(500).json({ error: 'Failed to load outreach history.' });
  }
});

app.get('/api/outreach/follow-ups-due', requireAuth, requirePermission('outreach:log'), async (req: AuthRequest, res: Response) => {
  try {
    const user = req.workspaceUser!;
    res.json({ followUps: await listFollowUpsDue(user.tenantId, new Date()) });
  } catch (error) {
    console.error('[API] follow-ups due failed:', error);
    res.status(500).json({ error: 'Failed to load follow-ups.' });
  }
});

// --- Phase 6: retention sweep (owner only, data:delete) ---

app.post('/api/workspace/retention/sweep', requireAuth, requirePermission('data:delete'), async (req: AuthRequest, res: Response) => {
  try {
    const user = req.workspaceUser!;
    const days = Number(req.body?.retentionDays ?? 365);
    if (!Number.isInteger(days) || days < 30 || days > 3650) {
      res.status(400).json({ error: 'retentionDays must be an integer between 30 and 3650.' }); return;
    }
    const deleted = await sweepRetention(user.tenantId, days);
    await recordAuditLog({
      tenantId: user.tenantId, userId: user.id, action: 'retention.sweep',
      resourceType: 'business', resourceId: user.tenantId, ip: req.ip, metadata: { deleted, retentionDays: days },
    });
    res.json({ deleted, retentionDays: days });
  } catch (error) {
    console.error('[API] retention sweep failed:', error);
    res.status(500).json({ error: 'Retention sweep failed.' });
  }
});

// Catch-all for unknown /api routes
app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'Endpoint not found.' });
});

async function startServer() {
  if (env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  if (env.GOOGLE_SERVICE_ACCOUNT_EMAIL && env.GOOGLE_PRIVATE_KEY) startSheetsPoller();

  app.listen(env.PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${env.PORT}`);
  });
}

startServer().catch((error) => {
  console.error('Failed to start server:', error);
  process.exit(1);
});
