# Official-Source Verification Checklist

Items below **must not be assumed** and must be verified against official documentation before enabling paid tiers, external APIs, or commercial use.

## 1. Infrastructure & Auth
- [ ] Cloud SQL for PostgreSQL Developer Edition (`asia-southeast1`) free-tier eligibility, storage/compute limits, and idle/billing terms.
- [ ] Cloud Run / AI Studio hosting limits, egress costs, and production scaling pricing.
- [ ] Firebase Authentication quotas, Google Sign-In OAuth consent screen verification requirements, and TOTP MFA pricing/availability.

## 2. Data Sources
- [ ] **OpenStreetMap Overpass API:** Current public endpoint usage/fair-use policy, rate limits, `User-Agent` requirement, and ODbL attribution obligations.
- [ ] **OpenStreetMap Nominatim:** Geocoding usage policy and prohibition on heavy automated queries (cache Patna/Jodhpur coordinates cleanly).
- [ ] **Google Places API (Unimplemented in MVP):** Current billing SKU pricing, monthly credits, strict storage/caching restrictions (`place_id` vs. other fields), attribution requirements, and prohibition/rules on exporting into Google Sheets.

## 3. AI Providers & Data Policies
- [ ] **Gemini API (`@google/genai`):** Current model IDs, free-tier quotas, RPM/TPM limits, per-token pricing, and **data-training policy on free vs. paid tiers**.
- [ ] **OpenAI / Anthropic / OpenRouter (Stubs only):** Verify pricing, structured-output support, and zero-data-retention/no-training API policies before wiring any key.

## 4. Integrations
- [ ] **Google Sheets API:** Exact quota limits (`batchUpdate`), `drive.file` scope classification, and verification process if app moves beyond personal testing.
- [ ] **Telegram Bot API:** Rate limits and bot data-handling terms before Phase 6.

## 5. Legal & Privacy
- [ ] **India DPDP Act 2023:** Rules on publicly available data, notice/erasure workflows, cross-border transfer requirements (noting `asia-southeast1` database region & US/global AI endpoints), and B2B outreach compliance.
- [ ] **Target Region Expansion:** Verify GDPR/PECR, CAN-SPAM, or CASL requirements before scanning non-India markets.
