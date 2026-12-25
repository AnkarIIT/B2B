import { and, eq, gte, sql } from 'drizzle-orm';
import { GoogleGenAI } from '@google/genai';
import type {
  AIProviderAdapter,
  AiGenerationRequest,
  AiGenerationResult,
  AiProviderId,
} from '../../../src/shared/contracts.ts';
import { aiOutputContractSchema, outreachPlaybookSchema, marketOpportunityReportSchema } from '../../../src/shared/schemas.ts';
import { db } from '../../../src/db/index.ts';
import { aiUsageLedger, tenants } from '../../../src/db/schema.ts';
import { getServerEnv } from '../../config/env.ts';
import { evaluateBudget, type BudgetState } from './budget.ts';

const GEMINI_DEFAULT_MODEL = 'gemini-flash-latest';
// Placeholder pricing until verified against official docs: 5 micros/token (~$5 / 1M tokens).
const GEMINI_MICROS_PER_TOKEN = 5;

function validateOutput(raw: unknown, kind?: string) {
  const schema = kind === 'outreach' ? outreachPlaybookSchema
    : kind === 'market' ? marketOpportunityReportSchema
    : aiOutputContractSchema;
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`AI output failed contract validation: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
  }
  return parsed.data;
}

function stripFences(text: string): string {
  return text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
}

function createUnimplementedStub(id: Exclude<AiProviderId, 'gemini' | 'ollama'>): AIProviderAdapter {
  return {
    id,
    isImplemented: false,
    isConfigured() {
      const env = getServerEnv();
      if (id === 'openai') return Boolean(env.OPENAI_API_KEY);
      if (id === 'anthropic') return Boolean(env.ANTHROPIC_API_KEY);
      return Boolean(env.OPENROUTER_API_KEY);
    },
    estimateMaxCostMicros() { return 0; },
    async generateStructured(): Promise<AiGenerationResult> {
      throw new Error(`Provider adapter "${id}" is not yet implemented.`);
    },
  };
}

const geminiAdapter: AIProviderAdapter = {
  id: 'gemini',
  isImplemented: true,
  isConfigured() {
    const env = getServerEnv();
    return Boolean(env.GEMINI_API_KEY && env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY');
  },
  estimateMaxCostMicros(inputChars: number, maxOutputTokens: number) {
    return (Math.ceil(inputChars / 4) + maxOutputTokens) * GEMINI_MICROS_PER_TOKEN;
  },
  async generateStructured(req: AiGenerationRequest): Promise<AiGenerationResult> {
    if (!req.promptVersion) throw new Error('Prompt version is required for structured AI generation.');
    const env = getServerEnv();
    const modelId = req.modelOverride || GEMINI_DEFAULT_MODEL;
    const started = Date.now();
    const ai = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
    const response = await ai.models.generateContent({
      model: modelId,
      contents: req.userPayloadJson,
      config: {
        systemInstruction: req.systemInstruction,
        maxOutputTokens: req.maxOutputTokens,
        temperature: 0.2,
        responseMimeType: 'application/json',
      },
    });
    const raw = response.text;
    if (!raw) throw new Error('Gemini returned no text output.');
    const parsed = JSON.parse(stripFences(raw)) as unknown;
    const inputTokens = response.usageMetadata?.promptTokenCount ?? Math.ceil(req.userPayloadJson.length / 4);
    const outputTokens = response.usageMetadata?.candidatesTokenCount ?? Math.ceil(raw.length / 4);
    return {
      provider: 'gemini', modelId, output: validateOutput(parsed, req.kind),
      inputTokens, outputTokens,
      estimatedCostMicros: (inputTokens + outputTokens) * GEMINI_MICROS_PER_TOKEN,
      latencyMs: Date.now() - started,
    };
  },
};

const ollamaAdapter: AIProviderAdapter = {
  id: 'ollama',
  isImplemented: true,
  isConfigured() { return true; }, // local; reachability is checked at call time
  estimateMaxCostMicros() { return 0; }, // local inference: no per-token spend
  async generateStructured(req: AiGenerationRequest): Promise<AiGenerationResult> {
    if (!req.promptVersion) throw new Error('Prompt version is required for structured AI generation.');
    const env = getServerEnv();
    const modelId = req.modelOverride || env.OLLAMA_MODEL;
    const started = Date.now();
    const res = await fetch(`${env.OLLAMA_BASE_URL.replace(/\/$/, '')}/api/chat`, {
      method: 'POST',
      signal: AbortSignal.timeout(120_000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: modelId,
        stream: false,
        format: 'json',
        messages: [
          { role: 'system', content: req.systemInstruction },
          { role: 'user', content: req.userPayloadJson },
        ],
        options: { num_predict: req.maxOutputTokens, temperature: 0.2 },
      }),
    });
    if (!res.ok) throw new Error(`Ollama request failed (HTTP ${res.status}). Is it running on ${env.OLLAMA_BASE_URL}?`);
    const data = await res.json() as {
      message?: { content?: string };
      prompt_eval_count?: number; eval_count?: number;
    };
    const raw = data.message?.content;
    if (!raw) throw new Error('Ollama returned no message content.');
    const parsed = JSON.parse(stripFences(raw)) as unknown;
    return {
      provider: 'ollama', modelId, output: validateOutput(parsed, req.kind),
      inputTokens: data.prompt_eval_count ?? Math.ceil(req.userPayloadJson.length / 4),
      outputTokens: data.eval_count ?? Math.ceil(raw.length / 4),
      estimatedCostMicros: 0,
      latencyMs: Date.now() - started,
    };
  },
};

export const AI_PROVIDER_REGISTRY: Record<AiProviderId, AIProviderAdapter> = {
  gemini: geminiAdapter,
  ollama: ollamaAdapter,
  openai: createUnimplementedStub('openai'),
  anthropic: createUnimplementedStub('anthropic'),
  openrouter: createUnimplementedStub('openrouter'),
};

/** Ordered provider candidates for a tenant. Local Ollama is always a free fallback. */
export function pickProviderCandidates(tenant: { preferredProvider: AiProviderId; routingMode: string }): AiProviderId[] {
  if (tenant.routingMode === 'manual') return [tenant.preferredProvider];
  const ordered: AiProviderId[] = [];
  for (const p of [tenant.preferredProvider, 'ollama', 'gemini'] as AiProviderId[]) {
    if (!ordered.includes(p)) ordered.push(p);
  }
  return ordered;
}

export interface BudgetCheckResult {
  allowed: boolean;
  reason?: string;
  monthlyCapMicros: number;
  monthlySpentMicros: number;
}

async function loadBudgetState(tenantId: string): Promise<BudgetState | null> {
  const [tenant] = await db
    .select({
      monthlyAiBudgetMicros: tenants.monthlyAiBudgetMicros,
      dailyAiBudgetMicros: tenants.dailyAiBudgetMicros,
      paidCallsUnlocked: tenants.paidCallsUnlocked,
      softAlertPct: tenants.softAlertPct,
    })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
  if (!tenant) return null;

  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const sumSince = async (since: Date) => {
    const [agg] = await db
      .select({ totalMicros: sql<number>`COALESCE(SUM(${aiUsageLedger.estimatedCostMicros}), 0)` })
      .from(aiUsageLedger)
      .where(and(eq(aiUsageLedger.tenantId, tenantId), gte(aiUsageLedger.createdAt, since)));
    return Number(agg?.totalMicros ?? 0);
  };
  return {
    paidCallsUnlocked: tenant.paidCallsUnlocked,
    monthlyCapMicros: tenant.monthlyAiBudgetMicros,
    dailyCapMicros: tenant.dailyAiBudgetMicros,
    softAlertPct: tenant.softAlertPct,
    monthlySpentMicros: await sumSince(monthStart),
    dailySpentMicros: await sumSince(dayStart),
  };
}

/**
 * Server-side budget circuit breaker checked before any PAID provider call.
 * Default cap is $0 (paidCallsUnlocked = false). Daily cap 0 = no daily limit.
 * Decision logic lives in budget.ts (pure, unit-tested matrix).
 */
export async function checkAiBudgetCircuitBreaker(
  tenantId: string,
  estimatedCostMicros: number,
): Promise<BudgetCheckResult> {
  const state = await loadBudgetState(tenantId);
  if (!state) return { allowed: false, reason: 'Workspace not found.', monthlyCapMicros: 0, monthlySpentMicros: 0 };
  const decision = evaluateBudget(state, estimatedCostMicros);
  return {
    allowed: decision.allowed, reason: decision.reason,
    monthlyCapMicros: state.monthlyCapMicros, monthlySpentMicros: state.monthlySpentMicros,
  };
}

/** Current spend vs soft-alert threshold — used after paid calls (Phase 5). */
export async function getBudgetStatus(tenantId: string) {
  const state = await loadBudgetState(tenantId);
  if (!state) return null;
  const decision = evaluateBudget(state, 0);
  return {
    monthlyCapMicros: state.monthlyCapMicros,
    monthlySpentMicros: state.monthlySpentMicros,
    monthlyPctUsed: decision.monthlyPctUsed,
    softAlertTriggered: decision.softAlertTriggered,
    softAlertPct: state.softAlertPct,
  };
}

export async function recordAiUsage(params: {
  tenantId: string; userId?: string | null; searchRunId?: string | null;
  provider: AiProviderId; modelId: string; operation: string;
  inputTokens: number; outputTokens: number; estimatedCostMicros: number;
  latencyMs: number; status: string;
}): Promise<void> {
  // Ledger writes are append-only; a failed write must not mask the generation result.
  try {
    await db.insert(aiUsageLedger).values({
      tenantId: params.tenantId,
      userId: params.userId ?? null,
      searchRunId: params.searchRunId ?? null,
      provider: params.provider,
      modelId: params.modelId,
      operation: params.operation,
      inputTokens: params.inputTokens,
      outputTokens: params.outputTokens,
      estimatedCostMicros: params.estimatedCostMicros,
      latencyMs: params.latencyMs,
      status: params.status,
    });
  } catch (error) {
    console.error('[AI] recordAiUsage failed:', error);
  }
}

export function validateAiArtifactPayload(payload: unknown) {
  return aiOutputContractSchema.safeParse(payload);
}

export function listProviderMetadata() {
  return (Object.values(AI_PROVIDER_REGISTRY) as AIProviderAdapter[]).map((p) => ({
    id: p.id,
    isImplemented: p.isImplemented,
    isConfigured: p.isConfigured(),
    phaseNote:
      p.id === 'gemini' ? 'Primary paid adapter (@google/genai) — gated by $0 budget cap'
        : p.id === 'ollama' ? 'Local adapter (localhost) — free, works at $0 cap'
        : 'Interface stub — requires API key & official pricing check',
  }));
}
