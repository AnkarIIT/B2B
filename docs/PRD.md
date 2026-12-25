# Product Requirements Document — B2B Sales Intelligence Engine

## 1. Purpose & Vision
A private, invite-only, AI-assisted B2B intelligence platform that turns legitimate public business data into ranked sales prospects (**Mode 1**) and evidence-backed market gap analyses (**Mode 2**), keeping humans strictly in the loop for outreach, sensitive operations, and spending.

The architecture is single-operator for MVP while isolating every record by `tenant_id` so multi-tenant commercialization remains a straightforward expansion.

## 2. Locked Phase 0 Decisions
- **Runtime Stack:** React 19 + Vite 8 + Tailwind CSS v4 + Express 4 (`server.ts`) + Managed Cloud SQL (PostgreSQL) with Drizzle ORM + Firebase Authentication behind an `AuthProvider` boundary.
- **Background Execution:** Lightweight PostgreSQL-backed `background_jobs` table and bounded in-process execution inside `server.ts` (no external queue or Redis in MVP).
- **MVP Data Sources:** OpenStreetMap (Overpass API) + user-provided CSV import behind `DataSourceAdapter`. Google Places API remains unimplemented until billing and caching terms are verified from official docs.
- **AI Providers:** Gemini (`@google/genai`) as primary adapter behind a multi-provider `AIProvider` interface, with clean interface stubs for OpenAI, Anthropic, and OpenRouter.
- **Initial Seed Market & Offering:**
  - Primary city/region: **Patna, Bihar, India** (secondary test seed: Jodhpur, Rajasthan, India).
  - Primary category: **Dental clinics & private healthcare clinics**.
  - Sample offering: **Custom Clinic Web App & Automated Appointment / Patient Portal** (online booking, digital records/reminders, local search visibility).
  - Primary legal jurisdiction: **India (DPDP Act 2023)** — flagged for official-source/legal review before commercial launch.
- **Default Monthly AI Hard Spend Cap:** **`$0` (`0` micros)** — blocks paid/unapproved AI calls by default until explicitly raised by the Owner in Settings.
- **CRM Strategy (Phase 4):** Google Sheets (`drive.file` least-privilege scope) using client-side short-lived Bearer token during manual sync — **no stored Google refresh tokens in MVP**.

## 3. Core Functional Modes

### Mode 1 — Sales Intelligence
1. Single location + business category + active offering selection.
2. Legitimate source discovery & deterministic deduplication (normalized domain, phone E.164, name + proximity).
3. Dual deterministic scoring:
   - **Quick Revenue Score** (0–100): Observable near-term need signals and offering fit.
   - **Long-Term Opportunity Score** (0–100): Scale, digital maturity, and retainer/expansion signals.
4. Evidence-based business audits for shortlisted leads and on-demand per lead.
5. Personalized outreach drafts & objection scripts (manual copy/send only).
6. Manual outreach tracking (channel, status, objection tag, follow-up due date, conversion outcome).

### Mode 2 — Market Opportunity Discovery
1. Market sampling for a single location + category.
2. Recurring evidence-supported problem clustering across the sample.
3. Concrete product/service proposals mapped to clustered problems.
4. Range estimates for build difficulty, cost, pricing, and recurring revenue (clearly marked as assumptions).
5. Ranking by demand evidence, estimated profitability, and implementation difficulty.

## 4. Mandatory AI Output Contract
Every AI-generated recommendation must validate against a strict Zod schema containing:
- `summary` — concise recommendation.
- `reasoning` — short logical justification.
- `evidence` — array of `{ claim, sourceRef, sourceUrl?, retrievedAt }`.
- `missing_information` — explicit list of unknown or unavailable data points.
- `assumptions_and_uncertainty` — `{ confidence: 'low' | 'medium' | 'high', assumptions: string[], uncertaintyNotes: string[] }`.

Claims lacking verified source references must never be presented as verified facts.
