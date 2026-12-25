import { describe, it, expect } from 'vitest';
import { evaluateBudget, type BudgetState } from '../budget.ts';

const base: BudgetState = {
  paidCallsUnlocked: true, monthlyCapMicros: 1_000_000, monthlySpentMicros: 0,
  dailyCapMicros: 0, dailySpentMicros: 0, softAlertPct: 80,
};

describe('evaluateBudget (hard cap matrix)', () => {
  it('allows a call well under an unlocked cap', () => {
    expect(evaluateBudget(base, 1000).allowed).toBe(true);
  });
  it('blocks ALL paid calls at the default $0 cap', () => {
    const d = evaluateBudget({ ...base, paidCallsUnlocked: false, monthlyCapMicros: 0 }, 1);
    expect(d.allowed).toBe(false);
    const d2 = evaluateBudget({ ...base, paidCallsUnlocked: false }, 1);
    expect(d2.allowed).toBe(false);
  });
  it('blocks when spend + estimate would exceed the monthly cap (boundary exclusive)', () => {
    expect(evaluateBudget({ ...base, monthlySpentMicros: 999_000 }, 1_000).allowed).toBe(true); // exactly at cap
    expect(evaluateBudget({ ...base, monthlySpentMicros: 999_000 }, 1_001).allowed).toBe(false);
    expect(evaluateBudget({ ...base, monthlySpentMicros: 1_000_000 }, 1).allowed).toBe(false);
  });
  it('enforces the daily cap when set, ignores it when 0', () => {
    expect(evaluateBudget({ ...base, dailyCapMicros: 5000, dailySpentMicros: 4999 }, 2).allowed).toBe(false);
    expect(evaluateBudget({ ...base, dailyCapMicros: 5000, dailySpentMicros: 4999 }, 1).allowed).toBe(true);
    expect(evaluateBudget({ ...base, dailySpentMicros: 10_000_000 }, 1000).allowed).toBe(true);
  });
  it('flags soft alert at/above threshold without blocking', () => {
    const d = evaluateBudget({ ...base, monthlySpentMicros: 795_000 }, 10_000);
    expect(d.allowed).toBe(true);
    expect(d.softAlertTriggered).toBe(true);
    expect(d.monthlyPctUsed).toBe(79.5);
    expect(evaluateBudget({ ...base, monthlySpentMicros: 100_000 }, 10_000).softAlertTriggered).toBe(false);
  });
  it('never soft-alerts at $0', () => {
    expect(evaluateBudget({ ...base, monthlyCapMicros: 0, paidCallsUnlocked: false }, 100).softAlertTriggered).toBe(false);
  });
});
