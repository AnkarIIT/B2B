import {
  bigint,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

// Enums
export const userRoleEnum = pgEnum('user_role', [
  'owner',
  'admin',
  'analyst',
  'sales_rep',
  'viewer',
]);
export const userStatusEnum = pgEnum('user_status', ['invited', 'active', 'suspended']);
export const tenantPlanEnum = pgEnum('tenant_plan', ['private_mvp', 'team', 'commercial']);
export const searchModeEnum = pgEnum('search_mode', ['sales_intel', 'market_discovery']);
export const dataSourceEnum = pgEnum('data_source', ['osm_overpass', 'csv_import']);
export const runStatusEnum = pgEnum('run_status', ['queued', 'running', 'completed', 'failed', 'cancelled']);
export const leadStatusEnum = pgEnum('lead_status', ['new', 'shortlisted', 'archived']);
export const artifactTypeEnum = pgEnum('artifact_type', [
  'business_audit',
  'outreach_script',
  'objection_playbook',
  'market_opportunity',
]);
export const aiProviderEnum = pgEnum('ai_provider', ['gemini', 'openai', 'anthropic', 'openrouter', 'ollama']);
export const routingModeEnum = pgEnum('routing_mode', ['auto', 'manual']);
export const outreachChannelEnum = pgEnum('outreach_channel', ['email', 'phone', 'dm', 'in_person']);
export const outreachStatusEnum = pgEnum('outreach_status', [
  'drafted',
  'approved',
  'sent',
  'replied',
  'objection',
  'converted',
  'closed_lost',
  'do_not_contact',
]);
export const approvalActionEnum = pgEnum('approval_action', [
  'crm_sync',
  'paid_ai_unlock',
  'bulk_delete',
  'telegram_alert',
  'export',
]);
export const approvalStatusEnum = pgEnum('approval_status', [
  'pending',
  'approved',
  'denied',
  'executed',
]);
export const jobStatusEnum = pgEnum('job_status', ['queued', 'running', 'completed', 'failed']);

// 1. Tenants (Root isolation boundary for every table)
export const tenants = pgTable('tenants', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  plan: tenantPlanEnum('plan').notNull().default('private_mvp'),
  jurisdiction: text('jurisdiction').notNull().default('IN_DPDP_2023'),
  // Strict $0 default (0 USD micro-units = blocks paid AI calls until explicitly raised)
  monthlyAiBudgetMicros: bigint('monthly_ai_budget_micros', { mode: 'number' }).notNull().default(0),
  dailyAiBudgetMicros: bigint('daily_ai_budget_micros', { mode: 'number' }).notNull().default(0),
  softAlertPct: integer('soft_alert_pct').notNull().default(80),
  paidCallsUnlocked: boolean('paid_calls_unlocked').notNull().default(false),
  routingMode: routingModeEnum('routing_mode').notNull().default('auto'),
  preferredProvider: aiProviderEnum('preferred_provider').notNull().default('gemini'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 2. Users (Invite-only allowlist mapped to Firebase Auth UID)
export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    uid: text('uid').notNull(),
    email: text('email').notNull(),
    displayName: text('display_name'),
    role: userRoleEnum('role').notNull().default('viewer'),
    status: userStatusEnum('status').notNull().default('active'),
    mfaVerifiedAt: timestamp('mfa_verified_at'),
    lastLoginAt: timestamp('last_login_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('users_uid_unique').on(table.uid),
    uniqueIndex('users_email_unique').on(table.email),
    index('users_tenant_idx').on(table.tenantId),
  ],
);

// 3. Invitations (Store SHA-256 token hash only — never raw invite tokens)
export const invitations = pgTable(
  'invitations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: userRoleEnum('role').notNull().default('viewer'),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    acceptedAt: timestamp('accepted_at'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('invitations_token_hash_unique').on(table.tokenHash),
    index('invitations_tenant_email_idx').on(table.tenantId, table.email),
  ],
);

// 4. Offerings (Mode 1 products/services catalog)
export const offerings = pgTable(
  'offerings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull(),
    targetCategory: text('target_category').notNull(),
    priceRangeLabel: text('price_range_label').notNull().default(''),
    targetPainPoints: jsonb('target_pain_points').$type<string[]>().notNull().default([]),
    idealCustomerSignals: jsonb('ideal_customer_signals').$type<string[]>().notNull().default([]),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('offerings_tenant_idx').on(table.tenantId)],
);

// 5. Configurable Location & Category Search Presets
export const searchPresets = pgTable(
  'search_presets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    city: text('city').notNull(),
    region: text('region').notNull(),
    countryCode: text('country_code').notNull().default('IN'),
    categoryKey: text('category_key').notNull(),
    sourceAdapter: dataSourceEnum('source_adapter').notNull().default('osm_overpass'),
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('search_presets_tenant_idx').on(table.tenantId)],
);

// 6. Search Runs
export const searchRuns = pgTable(
  'search_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    mode: searchModeEnum('mode').notNull(),
    locationQuery: text('location_query').notNull(),
    category: text('category').notNull(),
    offeringId: uuid('offering_id').references(() => offerings.id, { onDelete: 'set null' }),
    sourceAdapter: dataSourceEnum('source_adapter').notNull().default('osm_overpass'),
    status: runStatusEnum('status').notNull().default('queued'),
    budgetCapMicros: bigint('budget_cap_micros', { mode: 'number' }).notNull().default(0),
    spentMicros: bigint('spent_micros', { mode: 'number' }).notNull().default(0),
    resultCount: integer('result_count').notNull().default(0),
    dedupedCount: integer('deduped_count').notNull().default(0),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    completedAt: timestamp('completed_at'),
  },
  (table) => [index('search_runs_tenant_idx').on(table.tenantId, table.createdAt)],
);

// 7. Canonical Deduplicated Businesses
export const businesses = pgTable(
  'businesses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    normalizedName: text('normalized_name').notNull(),
    displayName: text('display_name').notNull(),
    phoneE164: text('phone_e164'),
    websiteDomain: text('website_domain'),
    websiteUrl: text('website_url'),
    address: text('address'),
    city: text('city'),
    region: text('region'),
    countryCode: text('country_code').default('IN'),
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    category: text('category').notNull(),
    sourceName: dataSourceEnum('source_name').notNull(),
    externalSourceId: text('external_source_id'),
    sourceRefs: jsonb('source_refs').$type<Array<{ source: string; ref: string; url?: string; attribution?: string }>>().notNull().default([]),
    verifiedFacts: jsonb('verified_facts').$type<Record<string, unknown>>().notNull().default({}),
    contentHash: text('content_hash').notNull(),
    doNotContact: boolean('do_not_contact').notNull().default(false),
    lastVerifiedAt: timestamp('last_verified_at').defaultNow().notNull(),
    retentionExpiresAt: timestamp('retention_expires_at'),
    deletedAt: timestamp('deleted_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('businesses_tenant_idx').on(table.tenantId),
    index('businesses_domain_idx').on(table.tenantId, table.websiteDomain),
    index('businesses_phone_idx').on(table.tenantId, table.phoneE164),
    uniqueIndex('businesses_source_unique').on(table.tenantId, table.sourceName, table.externalSourceId),
  ],
);

// 8. Deterministic Lead Scores per Search Run
export const leadScores = pgTable(
  'lead_scores',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    searchRunId: uuid('search_run_id')
      .notNull()
      .references(() => searchRuns.id, { onDelete: 'cascade' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    quickRevenueScore: integer('quick_revenue_score').notNull(),
    longTermScore: integer('long_term_score').notNull(),
    scoreBreakdown: jsonb('score_breakdown').$type<Record<string, unknown>>().notNull().default({}),
    status: leadStatusEnum('status').notNull().default('new'),
    rankPosition: integer('rank_position'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('lead_scores_run_business_unique').on(table.searchRunId, table.businessId),
    index('lead_scores_tenant_idx').on(table.tenantId),
  ],
);

// 9. AI Artifacts (Enforces mandatory structured JSON contract)
export const aiArtifacts = pgTable(
  'ai_artifacts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    searchRunId: uuid('search_run_id').references(() => searchRuns.id, { onDelete: 'set null' }),
    businessId: uuid('business_id').references(() => businesses.id, { onDelete: 'cascade' }),
    offeringId: uuid('offering_id').references(() => offerings.id, { onDelete: 'set null' }),
    artifactType: artifactTypeEnum('artifact_type').notNull(),
    modelProvider: aiProviderEnum('model_provider').notNull(),
    modelId: text('model_id').notNull(),
    promptVersion: text('prompt_version').notNull(),
    inputContentHash: text('input_content_hash').notNull(),
    outputJson: jsonb('output_json').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('ai_artifacts_tenant_idx').on(table.tenantId),
    index('ai_artifacts_cache_idx').on(table.tenantId, table.businessId, table.inputContentHash, table.promptVersion),
  ],
);

// 10. Manual Outreach Pipeline Logs (No stored Google refresh tokens)
export const outreachLogs = pgTable(
  'outreach_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    channel: outreachChannelEnum('channel').notNull(),
    status: outreachStatusEnum('status').notNull().default('drafted'),
    notes: text('notes').notNull().default(''),
    objectionTag: text('objection_tag'),
    nextFollowUpAt: timestamp('next_follow_up_at'),
    sheetsRowKey: text('sheets_row_key'),
    approvedBy: uuid('approved_by').references(() => users.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('outreach_logs_tenant_idx').on(table.tenantId, table.status)],
);

// 11. Mode 2 — Market Opportunities
export const marketOpportunities = pgTable(
  'market_opportunities',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    searchRunId: uuid('search_run_id')
      .notNull()
      .references(() => searchRuns.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    problemEvidence: jsonb('problem_evidence').$type<Array<Record<string, unknown>>>().notNull().default([]),
    proposedSolution: text('proposed_solution').notNull(),
    difficultyLevel: text('difficulty_level').notNull(),
    estCostRange: text('est_cost_range').notNull(),
    estPricing: text('est_pricing').notNull(),
    estMrrPotential: text('est_mrr_potential').notNull(),
    rankScore: integer('rank_score').notNull(),
    verifiedFacts: jsonb('verified_facts').$type<string[]>().notNull().default([]),
    assumptions: jsonb('assumptions').$type<string[]>().notNull().default([]),
    missingInformation: jsonb('missing_information').$type<string[]>().notNull().default([]),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('market_opportunities_tenant_idx').on(table.tenantId, table.searchRunId)],
);

// 12. AI Usage Ledger (Append-only micro-unit metering)
export const aiUsageLedger = pgTable(
  'ai_usage_ledger',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    searchRunId: uuid('search_run_id').references(() => searchRuns.id, { onDelete: 'set null' }),
    provider: aiProviderEnum('provider').notNull(),
    modelId: text('model_id').notNull(),
    operation: text('operation').notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    estimatedCostMicros: bigint('estimated_cost_micros', { mode: 'number' }).notNull().default(0),
    latencyMs: integer('latency_ms').notNull().default(0),
    status: text('status').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('ai_usage_ledger_tenant_idx').on(table.tenantId, table.createdAt)],
);

// 13. CRM Sync State (No Google OAuth refresh tokens stored!)
export const crmSyncState = pgTable(
  'crm_sync_state',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    adapter: text('adapter').notNull().default('google_sheets'),
    externalSheetId: text('external_sheet_id').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: uuid('entity_id').notNull(),
    rowKey: text('row_key').notNull(),
    lastSyncedHash: text('last_synced_hash').notNull(),
    lastDirection: text('last_direction').notNull(),
    syncedAt: timestamp('synced_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('crm_sync_entity_unique').on(table.tenantId, table.adapter, table.entityType, table.entityId),
  ],
);

// 14. Human-in-the-Loop Approval Requests
export const approvalRequests = pgTable(
  'approval_requests',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    requestedBy: uuid('requested_by').references(() => users.id, { onDelete: 'set null' }),
    actionType: approvalActionEnum('action_type').notNull(),
    payloadSummary: jsonb('payload_summary').$type<Record<string, unknown>>().notNull().default({}),
    status: approvalStatusEnum('status').notNull().default('pending'),
    reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: timestamp('reviewed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('approval_requests_tenant_idx').on(table.tenantId, table.status)],
);

// 15. Lightweight PostgreSQL Background Jobs Table (Replaces Redis/external queue for MVP)
export const backgroundJobs = pgTable(
  'background_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    jobType: text('job_type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    status: jobStatusEnum('status').notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    errorSummary: text('error_summary'),
    runAfter: timestamp('run_after').defaultNow().notNull(),
    startedAt: timestamp('started_at'),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('background_jobs_queue_idx').on(table.status, table.runAfter)],
);

// 16. Append-Only Security & Action Audit Logs (Redacted — no secrets or raw PII)
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id'),
    ipHash: text('ip_hash'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('audit_logs_tenant_idx').on(table.tenantId, table.createdAt)],
);
