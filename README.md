# B2B Sales Intelligence Engine

A private, invite-only B2B sales-intelligence and market-opportunity platform. It discovers businesses from OpenStreetMap, deduplicates and scores them deterministically (no AI spend), inspects their websites, generates evidence-backed AI audits and outreach playbooks, aggregates gaps across a market to surface software opportunities, and syncs leads to Google Sheets — every external write behind explicit human approval.

## Features

**Mode 1 — Sales Intelligence**
- Live business discovery via the OpenStreetMap Overpass API, with Nominatim bounding-box fallback
- Fuzzy deduplication (Jaro–Winkler + domain/phone matching) and deterministic lead scoring — Quick Revenue and Long-Term Opportunity scores, computed in plain TypeScript, never by an LLM
- Technical website inspector: HTTPS/redirect checks, latency, meta/OpenGraph extraction, CMS & tech-stack detection (WordPress, Shopify, Wix, analytics, booking widgets, live chat) — with an SSRF guard (private/reserved IPs and credentials blocked, redirects re-validated, 5s/1 MB caps)
- Evidence-backed AI audits that strictly separate `verified_facts`, `assumptions`, and `missing_info`, plus personalized outreach playbooks (email sequence, LinkedIn note, call script, objection handling)
- Providers: Google Gemini (paid, budget-gated) and local Ollama (free, works at $0 budget)

**Mode 2 — Market Opportunity Discovery**
- Deterministic cross-prospect gap aggregation (e.g. "% of HVAC businesses lacking online booking")
- LLM-synthesized SaaS/managed-service opportunities with difficulty (1–5), estimated build cost, recommended $/month pricing, and estimated ARR potential — money figures always labelled as assumptions

**CRM & operations**
- Google Sheets bi-directional sync behind a human-in-the-loop approval gatekeeper — nothing is written externally without a reviewer clicking *Approve & Execute*; sheet status edits poll back every 60s for approved sheets
- Team management: hashed-token invites (7-day expiry), role/status administration with last-owner protection
- Outreach logging with follow-up tracking and optional Telegram alerts
- Retention sweep for expired business records, append-only audit logs, tenant isolation on every query

**Cost & safety defaults**
- Monthly AI budget defaults to **$0** — paid LLM calls are blocked by a server-side circuit breaker until an owner explicitly unlocks spend
- Invite-only access (Firebase Auth + allowlist), role-based permissions, rate limiting, CSP/security headers

## Tech stack

React 19 + Vite + Tailwind CSS v4 · Express + TypeScript (tsx) · PostgreSQL via Drizzle ORM · Firebase Auth · Zod · Vitest

## Prerequisites

- Node.js 18+
- A PostgreSQL database (schema: 16 tables defined in [`src/db/schema.ts`](src/db/schema.ts) — apply it with Drizzle Kit before first run)
- A Firebase project for Google Sign-In (the public client config lives in [`firebase.config.json`](firebase.config.json))
- Optional: a Gemini API key, a local [Ollama](https://ollama.com) install, Google service-account credentials for Sheets, Telegram bot credentials

## Quickstart

```bash
npm install
cp .env.example .env   # then fill in the values below
npm run dev            # http://localhost:3000
```

1. Set the `SQL_*` variables in `.env` to your PostgreSQL instance (discrete variables only — no `DATABASE_URL`).
2. First sign-in bootstraps the workspace: the first authenticated user becomes `owner` (restrict with `INITIAL_OWNER_EMAIL`). Everyone else needs an invite from *Team & Outreach*.
3. On the Overview tab, run a discovery (city + category), then use **Audit Prospect** on any lead to inspect its website and generate an audit.
4. For local, zero-cost AI: install Ollama, run `ollama pull llama3.1`, and select it under *AI Routing & Caps*. Gemini works the same way once a key is set **and** the monthly budget is unlocked by the owner (Settings → *Spend Controls*).

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Dev server (Express API + Vite middleware) on `PORT` (default 3000) |
| `npm run build` | Production frontend build into `dist/` |
| `npm start` | Production server (serves `dist/` + API), requires `NODE_ENV=production` |
| `npm test` | Vitest unit/E2E-pipeline suite (41 tests) |
| `npm run lint` | TypeScript typecheck (`tsc --noEmit`) |

## Environment variables

See [`.env.example`](.env.example) for the full annotated list. The important ones:

| Variable | Purpose |
| --- | --- |
| `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME` | PostgreSQL connection (discrete vars only) |
| `GEMINI_API_KEY` | Google Gemini — paid calls stay blocked at the default $0 budget |
| `DEFAULT_MONTHLY_AI_BUDGET_MICROS` | Initial monthly spend cap in micro-dollars (1 USD = 1,000,000); `0` = locked |
| `INITIAL_OWNER_EMAIL` | Optional: restricts first-run owner bootstrap to this email |
| `OLLAMA_BASE_URL`, `OLLAMA_MODEL` | Local Ollama (localhost-only, free) |
| `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_PRIVATE_KEY` | Sheets sync credentials (share the target sheet with this account), or pass a per-request user token instead |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Optional budget/completion/follow-up alerts |
| `PORT`, `NODE_ENV`, `APP_URL` | Server runtime |

## Project structure

```
server.ts                  Express API + Vite integration
server/services/
  sources/                 OpenStreetMap Overpass client + registry
  dedupe/                  Name/domain normalization, Jaro–Winkler dedupe
  scoring/                 Deterministic lead scorer
  scraper/                 Website inspector (SSRF-guarded)
  ai/                      Gemini/Ollama router, budget breaker, audit & outreach generators
  market/                  Mode-2 gap aggregator + opportunity synthesizer
  crm/                     Google Sheets adapter + approval gatekeeper (approvals/)
  notifications/           Telegram alerts
src/
  App.tsx                  Dashboard (Overview, Markets, Routing, CRM, Team, Activity)
  db/                      Drizzle schema, client, repository (all tenant-scoped)
  middleware/              Firebase Auth + RBAC
  shared/                  Contracts, Zod schemas, permission matrix
docs/                      PRD, security architecture, privacy & retention, verification checklist
plan.md                    Master engineering plan & roadmap (single source of truth)
```

## How the pieces fit

Discovery writes deduplicated businesses + deterministic scores to PostgreSQL. *Audit Prospect* inspects the website, then (budget permitting) an LLM synthesizes an audit and outreach playbook saved as artifacts; at $0 the inspector facts are still shown with an "AI blocked" notice. *Market Opportunity Discovery* aggregates inspection gaps across a run and asks the LLM to turn them into ranked opportunities with cost/ARR estimates. CRM sync is preview → approval request → reviewer executes; sheet-side status edits (`Contacted`, `Do Not Contact`, …) poll back within 60 seconds.

## Compliance & security

- Public B2B corporate records only (name, address, public phone/website) — no private-individual PII harvesting
- Default jurisdiction: India (DPDP Act 2023); GDPR/CCPA opt-out supported
- OpenStreetMap data under ODbL — “Data © OpenStreetMap contributors”
- No automated external sends: CRM pushes, notifications, and paid-AI unlocks all require human approval
- Details: [`docs/security-architecture.md`](docs/security-architecture.md), [`docs/privacy-and-retention.md`](docs/privacy-and-retention.md)

## Documentation

- [`plan.md`](plan.md) — master plan, architecture rules, phase roadmap
- [`docs/PRD.md`](docs/PRD.md) — product requirements
- [`docs/verification-checklist.md`](docs/verification-checklist.md) — items to verify against official sources before commercial use

## Verify

```bash
npm test        # 41 tests: dedupe, scoring, scraper (+SSRF), budget matrix, market aggregator, Sheets diff, pipeline E2E
npm run lint    # tsc --noEmit
npm run build   # production bundle
```
