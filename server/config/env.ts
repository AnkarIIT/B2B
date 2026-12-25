import { z } from 'zod';

/**
 * Server-only environment validation schema.
 * Never import this module in client-side React components.
 */
const serverEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  APP_URL: z.string().url().optional().or(z.literal('')),

  // Managed Cloud SQL for PostgreSQL (discrete SQL_* variables only — never DATABASE_URL)
  SQL_HOST: z.string().min(1).optional(),
  SQL_USER: z.string().min(1).optional(),
  SQL_PASSWORD: z.string().min(1).optional(),
  SQL_DB_NAME: z.string().min(1).optional(),
  SQL_ADMIN_USER: z.string().min(1).optional(),
  SQL_ADMIN_PASSWORD: z.string().min(1).optional(),

  // Firebase Admin project id (server-side; client config uses VITE_FIREBASE_* vars)
  FIREBASE_PROJECT_ID: z.string().min(1).optional(),

  // Invite-only initial owner restriction (optional; if unset, first authenticated user claims owner)
  INITIAL_OWNER_EMAIL: z.string().email().optional().or(z.literal('')),

  // AI provider keys (server-side only; Gemini is primary, others are stubs in Phase 0)
  GEMINI_API_KEY: z.string().min(1).optional(),
  OPENAI_API_KEY: z.string().min(1).optional(),
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  OPENROUTER_API_KEY: z.string().min(1).optional(),
  // Local Ollama (Phase 2). Localhost-only: validated in getServerEnv/post-parse below.
  OLLAMA_BASE_URL: z.string().url().default('http://localhost:11434'),
  OLLAMA_MODEL: z.string().min(1).default('llama3.1'),

  // Optional notifications (Phase 6)
  TELEGRAM_BOT_TOKEN: z.string().min(1).optional(),
  TELEGRAM_CHAT_ID: z.string().min(1).optional(),

  // Google Sheets CRM (Phase 4). Service-account path; a per-request user bearer
  // token (header x-google-access-token) may override it and is never stored.
  GOOGLE_SERVICE_ACCOUNT_EMAIL: z.string().email().optional().or(z.literal('')),
  GOOGLE_PRIVATE_KEY: z.string().min(1).optional(),
  GOOGLE_SHEET_NAME: z.string().min(1).default('Sheet1'),

  // Hard default monthly spend cap in USD micro-units (0 = strict $0 free-tier / manual approval only)
  DEFAULT_MONTHLY_AI_BUDGET_MICROS: z.coerce.number().int().min(0).default(0),

  // Discovery user-agent for OpenStreetMap / Overpass fair-use compliance (Phase 2)
  OSM_USER_AGENT: z.string().min(3).default('B2BSalesIntelEngine/0.1 (private-research)'),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

let cachedEnv: ServerEnv | null = null;

export function getServerEnv(): ServerEnv {
  if (cachedEnv) return cachedEnv;
  const parsed = serverEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join('.') || 'env'}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid server environment configuration: ${issues}`);
  }
  const ollamaHost = new URL(parsed.data.OLLAMA_BASE_URL).hostname;
  if (!['localhost', '127.0.0.1', '::1'].includes(ollamaHost)) {
    throw new Error('OLLAMA_BASE_URL must point to localhost (local-only provider).');
  }
  cachedEnv = parsed.data;
  return cachedEnv;
}

/**
 * Returns non-sensitive provider readiness booleans safe to show inside an authenticated admin view.
 * Never returns raw API keys, DB credentials, or secrets.
 */
export function getProviderAvailability() {
  const env = getServerEnv();
  return {
    gemini: Boolean(env.GEMINI_API_KEY && env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'),
    openai: Boolean(env.OPENAI_API_KEY),
    anthropic: Boolean(env.ANTHROPIC_API_KEY),
    openrouter: Boolean(env.OPENROUTER_API_KEY),
    ollama: true, // local; reachability checked at call time
    telegram: Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID),
    googleSheets: Boolean(env.GOOGLE_SERVICE_ACCOUNT_EMAIL && env.GOOGLE_PRIVATE_KEY),
  };
}
