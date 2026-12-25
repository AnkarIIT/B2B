import { describe, it, expect } from 'vitest';
import { computeRetentionCutoff, hashInviteToken } from '../../../src/db/repository.ts';
import {
  createInvitationSchema, createOutreachLogSchema, updateUserSchema,
} from '../../../src/shared/schemas.ts';

describe('Phase 6: invite token hashing', () => {
  it('is deterministic sha256 hex and never equals the raw token', () => {
    const h = hashInviteToken('raw-token-value');
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toContain('raw-token');
    expect(hashInviteToken('raw-token-value')).toBe(h);
    expect(hashInviteToken('other')).not.toBe(h);
  });
});

describe('Phase 6: input schemas', () => {
  it('normalizes invite email and defaults role to viewer', () => {
    const p = createInvitationSchema.parse({ email: '  USER@Example.COM ' });
    expect(p.email).toBe('user@example.com');
    expect(p.role).toBe('viewer');
  });
  it('rejects owner role at invite creation', () => {
    expect(createInvitationSchema.safeParse({ email: 'a@b.com', role: 'owner' }).success).toBe(false);
  });
  it('requires at least one field on user update', () => {
    expect(updateUserSchema.safeParse({}).success).toBe(false);
    expect(updateUserSchema.safeParse({ role: 'analyst' }).success).toBe(true);
  });
  it('defaults outreach status to drafted and validates channel/status enums', () => {
    expect(createOutreachLogSchema.parse({ channel: 'email' }).status).toBe('drafted');
    expect(createOutreachLogSchema.safeParse({ channel: 'sms' }).success).toBe(false);
    expect(createOutreachLogSchema.safeParse({ channel: 'phone', status: 'bogus' }).success).toBe(false);
    expect(createOutreachLogSchema.safeParse({ channel: 'phone', nextFollowUpAt: '2026-01-01T00:00:00Z' }).success).toBe(true);
  });
});

describe('Phase 6: retention cutoff', () => {
  it('computes cutoff = now - retentionDays', () => {
    const now = new Date('2026-12-25T00:00:00Z');
    expect(computeRetentionCutoff(365, now).toISOString()).toBe('2025-12-25T00:00:00.000Z');
    expect(computeRetentionCutoff(30, now).getTime()).toBeLessThan(computeRetentionCutoff(10, now).getTime());
  });
});
