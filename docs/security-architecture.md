# Security Architecture

## 1. Access Control & Invite-Only Model
- **No public registration:** Self-signup is blocked at both API and UI layers.
- **First-run owner claim:** When the `users` table is empty, the first verified Firebase Auth user may claim the initial `owner` seat inside an atomic transaction (restricted to `INITIAL_OWNER_EMAIL` when configured in server env vars). Once an `owner` exists, all subsequent logins require an `active` row in `users` or a valid, unexpired, single-use hashed invitation token in `invitations`.
- **Server-side verification:** Every protected `/api/*` route verifies the Firebase ID token cryptographically via `firebase-admin/auth` (`verifyIdToken`) and resolves `tenant_id`, `role`, and `status` from PostgreSQL. Client-supplied `tenant_id` or `role` values are never trusted.
- **MFA posture:** Google Sign-In inherits the user's Google account 2-Step Verification. Firebase TOTP MFA enforcement and re-authentication rules are documented for console configuration before any multi-user or commercial rollout (`[VERIFY WITH OFFICIAL SOURCE]`).

## 2. Role-Based Access Control (RBAC)
Roles defined in `src/shared/permissions.ts`:
- `owner` — full workspace control, spend caps, invitations, destructive deletes, approvals.
- `admin` — run searches, manage offerings/config, approve outreach/CRM syncs, invite analysts/reps.
- `analyst` — run discovery/audits, edit market discovery insights, no cap or invite changes.
- `sales_rep` — view prospects/audits, log manual outreach and follow-ups, no config or cap changes.
- `viewer` — read-only access.

## 3. Data & Tenant Isolation
- Every domain table includes `tenant_id UUID NOT NULL` with foreign keys to `tenants.id`.
- Repository helpers must scope queries by the authenticated user's `tenant_id`.
- PostgreSQL Row-Level Security (RLS) policies are planned prior to multi-tenant commercialization.

## 4. Secrets & Environment Hygiene
- Server secrets (`GEMINI_API_KEY`, `SQL_*`, optional `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `TELEGRAM_BOT_TOKEN`, `INITIAL_OWNER_EMAIL`) live solely in server `process.env`.
- Zero secrets are permitted in `VITE_*` variables, frontend bundles, database columns, or git history.
- Google Workspace OAuth (Phase 4) uses short-lived client-side Bearer tokens passed only during user-initiated manual sync — **zero Google refresh tokens are stored in the database in MVP**.

## 5. Application & Outbound Protections
- **Parameterized Queries:** Drizzle ORM query builders exclusively for CRUD; raw SQL prohibited for untrusted input.
- **Input & Output Validation:** Zod schemas validate API inputs, server env vars, and AI JSON outputs.
- **Security Headers & CORS:** Baseline response headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, conservative `Content-Security-Policy` compatible with Vite/Firebase popup auth). No wildcard CORS on authenticated routes.
- **Website Audit SSRF Guard (Phase 2):** Any backend fetch of public business websites must restrict schemes to `http:` / `https:`, resolve DNS and block loopback/private/link-local/cloud-metadata IPs (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.169.254`, IPv6 loopback/ULA), revalidate redirects, and enforce strict timeouts and response byte caps.
- **Prompt Injection Defense:** External website text and reviews are untrusted data, isolated in structured delimiters with no tool execution enabled during audit prompts.
- **Formula-Injection Escaping (Phase 4):** Prefix CSV/Sheets cells starting with `=`, `+`, `-`, `@`, `\t`, or `\r` before export.
- **Human Approval Gates:** External exports, batch CRM syncs, and destructive deletions require an approved row in `approval_requests`.
- **Audit Logging:** Append-only `audit_logs` records security-relevant actions with secrets, tokens, and unnecessary PII stripped before write.

## 6. Phase 5 Hardening (verified)
- **Budget circuit breaker:** Pure decision function `server/services/ai/budget.ts` (unit-tested matrix: $0 blocks all paid calls, monthly boundary exclusive, optional daily cap, soft-alert ≥ threshold). DB state loaded in `router.ts`; generation serialized per tenant (`withTenantLock` in `generators.ts`) so concurrent calls can't both pass against stale spend. Soft alert fires at most once/tenant/day → `budget.soft_alert` audit log + Telegram `budget_warning`. Ollama/local + deterministic scraping/aggregation remain available at $0 (acceptance fallback).
- **CSP live:** `Content-Security-Policy` set on every response in `server.ts` — strict in production (`script-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`, Firebase connect-src allowlist), relaxed only for Vite dev (`unsafe-inline`/`unsafe-eval`, localhost ws). HSTS sent in production over HTTPS. Verified via curl against the running server.
- **Rate limiting:** Global 120 req/min/IP plus a stricter 15/min/IP bucket on AI-spend routes (`POST /audit`, `POST /api/market/analyze`).
- **XSS:** React text rendering everywhere (AI output rendered as text nodes); external `websiteUrl` hrefs from OSM data only rendered as links when `http(s)://` (blocks `javascript:` URLs).
- **Formula injection:** `escapeSheetCell` prefixes `= + - @ tab CR` leading cells in CRM rows.
- **SQL:** All queries via Drizzle builders/`sql` templates with bound parameters; no `sql.raw`, no string-concatenated SQL (grep-verified). Tenant scoping in repository helpers.
- **Dependencies (`npm audit`):** 0 critical, 0 high. 4 moderates confined to the `drizzle-kit` dev-tooling chain (`@esbuild-kit/*` → old esbuild); the only fix is a breaking downgrade of drizzle-kit, deliberately not applied — runtime deps unaffected.
- **E2E:** `server/services/__tests__/pipeline.e2e.test.ts` runs discovery→dedupe→scoring→scrape (injected fetch)→aggregation→CRM preview diff with the $0-gate assertion; DB writes substituted with in-memory row shapes (no test Postgres in repo env).
