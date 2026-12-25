import crypto from 'crypto';
import type { AiGenerationResult } from '../../../src/shared/contracts.ts';
import {
  countAuditLogsSince, findCachedArtifact, getTenantAiSettings, recordAuditLog, saveAiArtifact,
} from '../../../src/db/repository.ts';
import {
  AI_PROVIDER_REGISTRY, checkAiBudgetCircuitBreaker, getBudgetStatus, pickProviderCandidates, recordAiUsage,
} from './router.ts';
import { sendSafeSummary } from '../notifications/telegram.ts';

/**
 * Serialize AI generation per tenant (Phase 5): without this, concurrent
 * requests could each pass the pre-call budget check against the same
 * stale spend total and collectively overshoot the hard cap.
 */
const tenantLocks = new Map<string, Promise<unknown>>();
async function withTenantLock<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  const previous = tenantLocks.get(tenantId) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(fn);
  tenantLocks.set(tenantId, run);
  try { return await run; } finally {
    if (tenantLocks.get(tenantId) === run) tenantLocks.delete(tenantId);
  }
}

/** Fire the soft-budget alert at most once per tenant per UTC day. */
async function maybeFireSoftAlert(tenantId: string, userId: string): Promise<void> {
  const status = await getBudgetStatus(tenantId).catch(() => null);
  if (!status?.softAlertTriggered) return;
  const dayStart = new Date();
  dayStart.setUTCHours(0, 0, 0, 0);
  const already = await countAuditLogsSince(tenantId, 'budget.soft_alert', dayStart).catch(() => 1);
  if (already > 0) return;
  await recordAuditLog({
    tenantId, userId, action: 'budget.soft_alert', resourceType: 'tenant', resourceId: tenantId,
    metadata: { monthlyPctUsed: status.monthlyPctUsed, softAlertPct: status.softAlertPct },
  });
  await sendSafeSummary({
    eventType: 'budget_warning',
    summaryText: `AI spend at ${status.monthlyPctUsed}% of monthly cap (soft alert ${status.softAlertPct}%).`,
  });
}

export type ArtifactType = 'business_audit' | 'outreach_script';

export interface GenerationOutcome {
  result?: AiGenerationResult;
  artifact?: Awaited<ReturnType<typeof saveAiArtifact>>;
  cached?: boolean;
  blockedReason?: string;
}

/** Stable content hash excluding volatile inspection fields (timestamps/latency). */
export function hashGenerationInput(parts: Record<string, unknown>): string {
  const strip = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(strip);
    if (v && typeof v === 'object') {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .filter(([k]) => k !== 'inspectedAt' && k !== 'latencyMs')
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, val]) => [k, strip(val)]),
      );
    }
    return v;
  };
  return crypto.createHash('sha256').update(JSON.stringify(strip(parts))).digest('hex');
}

/**
 * Provider-candidate loop shared by audit/outreach generators:
 * cache → budget-gate paid providers → call → ledger → persist artifact.
 * Local Ollama (0 micros) is exempt from the paid budget gate.
 */
type GenerateParams = {
  tenantId: string; userId: string; searchRunId?: string | null;
  businessId?: string | null; offeringId?: string | null;
  artifactType?: ArtifactType | null; kind: 'audit' | 'outreach' | 'market'; operation: string;
  promptVersion: string; systemInstruction: string; userPayloadJson: string;
  inputContentHash: string; maxOutputTokens: number;
};

export async function generateWithProviders(params: GenerateParams): Promise<GenerationOutcome> {
  return withTenantLock(params.tenantId, async () => {
    const outcome = await generateWithProvidersLocked(params);
    if (outcome.result && outcome.result.provider !== 'ollama') {
      await maybeFireSoftAlert(params.tenantId, params.userId).catch(() => undefined);
    }
    return outcome;
  });
}

async function generateWithProvidersLocked(params: {
  tenantId: string; userId: string; searchRunId?: string | null;
  businessId?: string | null; offeringId?: string | null;
  artifactType?: ArtifactType | null; kind: 'audit' | 'outreach' | 'market'; operation: string;
  promptVersion: string; systemInstruction: string; userPayloadJson: string;
  inputContentHash: string; maxOutputTokens: number;
}): Promise<GenerationOutcome> {
  if (params.businessId && params.artifactType) {
    const cached = await findCachedArtifact({
      tenantId: params.tenantId, businessId: params.businessId,
      inputContentHash: params.inputContentHash, promptVersion: params.promptVersion,
      artifactType: params.artifactType,
    });
    if (cached) return { cached: true, artifact: cached };
  }

  const tenant = await getTenantAiSettings(params.tenantId);
  if (!tenant) return { blockedReason: 'Workspace not found.' };

  let lastReason = 'No AI provider is available. Configure a local Ollama model or unlock paid AI in Settings.';
  for (const providerId of pickProviderCandidates(tenant)) {
    const adapter = AI_PROVIDER_REGISTRY[providerId];
    if (!adapter.isImplemented || !adapter.isConfigured()) continue;

    const estimated = adapter.estimateMaxCostMicros(params.userPayloadJson.length, params.maxOutputTokens, '');
    if (providerId !== 'ollama') {
      const budget = await checkAiBudgetCircuitBreaker(params.tenantId, estimated);
      if (!budget.allowed) { lastReason = budget.reason ?? 'AI budget blocked.'; continue; }
    }

    const started = Date.now();
    try {
      const result = await adapter.generateStructured({
        tenantId: params.tenantId, userId: params.userId,
        searchRunId: params.searchRunId ?? undefined,
        taskTier: 'tier_2_balanced', kind: params.kind,
        systemInstruction: params.systemInstruction,
        userPayloadJson: params.userPayloadJson,
        maxOutputTokens: params.maxOutputTokens,
        promptVersion: params.promptVersion,
      });
      await recordAiUsage({
        tenantId: params.tenantId, userId: params.userId, searchRunId: params.searchRunId ?? null,
        provider: result.provider, modelId: result.modelId, operation: params.operation,
        inputTokens: result.inputTokens, outputTokens: result.outputTokens,
        estimatedCostMicros: result.estimatedCostMicros, latencyMs: result.latencyMs, status: 'ok',
      });
      const artifact = params.businessId && params.artifactType ? await saveAiArtifact({
        tenantId: params.tenantId, searchRunId: params.searchRunId, businessId: params.businessId,
        offeringId: params.offeringId, artifactType: params.artifactType,
        modelProvider: result.provider, modelId: result.modelId,
        promptVersion: params.promptVersion, inputContentHash: params.inputContentHash,
        outputJson: result.output as Record<string, unknown>,
      }) : undefined;
      return { result, artifact };
    } catch (error) {
      lastReason = error instanceof Error ? error.message : 'AI provider call failed.';
      await recordAiUsage({
        tenantId: params.tenantId, userId: params.userId, searchRunId: params.searchRunId ?? null,
        provider: providerId, modelId: '', operation: params.operation,
        inputTokens: 0, outputTokens: 0, estimatedCostMicros: 0,
        latencyMs: Date.now() - started, status: 'error',
      });
    }
  }
  return { blockedReason: lastReason };
}
