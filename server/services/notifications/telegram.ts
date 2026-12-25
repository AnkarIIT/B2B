import { getServerEnv } from '../../config/env.ts';

/**
 * Safe Telegram alert dispatcher (Phase 4).
 * Best-effort: unconfigured or failed sends return false and never throw,
 * so notification problems can never break the calling workflow.
 * Callers must pass summary text only — no secrets, tokens, or raw PII.
 */
export async function sendSafeSummary(event: {
  eventType: 'budget_warning' | 'job_completed' | 'follow_up_due';
  summaryText: string;
}): Promise<boolean> {
  const env = getServerEnv();
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: env.TELEGRAM_CHAT_ID,
        text: `[B2B · ${event.eventType}] ${event.summaryText}`.slice(0, 1000),
        disable_web_page_preview: true,
      }),
    });
    return res.ok;
  } catch (error) {
    console.error('[Telegram] send failed:', error instanceof Error ? error.message : 'unknown error');
    return false;
  }
}
