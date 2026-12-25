/**
 * Pure budget-circuit-breaker logic (Phase 5). No DB/env imports so the
 * full decision matrix is unit-testable. Router supplies the DB numbers.
 */
export interface BudgetState {
  paidCallsUnlocked: boolean;
  monthlyCapMicros: number;
  monthlySpentMicros: number;
  /** 0 = no daily limit. */
  dailyCapMicros: number;
  dailySpentMicros: number;
  softAlertPct: number;
}

export interface BudgetDecision {
  allowed: boolean;
  reason?: string;
  /** True when spend has crossed the soft-alert threshold of the monthly cap. */
  softAlertTriggered: boolean;
  /** Monthly spend as % of cap (0 when cap is 0). */
  monthlyPctUsed: number;
}

export function evaluateBudget(state: BudgetState, estimatedCostMicros: number): BudgetDecision {
  const monthlyPctUsed = state.monthlyCapMicros > 0
    ? Math.round((state.monthlySpentMicros / state.monthlyCapMicros) * 1000) / 10
    : 0;
  const softAlertTriggered = state.monthlyCapMicros > 0
    && state.monthlySpentMicros + estimatedCostMicros >= (state.monthlyCapMicros * state.softAlertPct) / 100;

  if (!state.paidCallsUnlocked || state.monthlyCapMicros <= 0) {
    return {
      allowed: false, monthlyPctUsed, softAlertTriggered: false,
      reason: 'Strict $0 budget cap active. Paid AI calls remain blocked until explicitly unlocked in Settings. Local Ollama remains available.',
    };
  }
  if (state.monthlySpentMicros + estimatedCostMicros > state.monthlyCapMicros) {
    return {
      allowed: false, monthlyPctUsed, softAlertTriggered,
      reason: 'Monthly AI spend limit would be exceeded. Call blocked by budget circuit breaker.',
    };
  }
  if (state.dailyCapMicros > 0 && state.dailySpentMicros + estimatedCostMicros > state.dailyCapMicros) {
    return {
      allowed: false, monthlyPctUsed, softAlertTriggered,
      reason: 'Daily AI spend limit would be exceeded. Call blocked by budget circuit breaker.',
    };
  }
  return { allowed: true, monthlyPctUsed, softAlertTriggered };
}
