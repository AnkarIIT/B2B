# Privacy, Data Retention & Third-Party Processing

> **Notice:** This document is an engineering governance template, not legal advice. All statutory interpretations must be verified against official government sources and qualified legal counsel prior to commercial launch.

## 1. Primary Jurisdiction
- **Initial Operating Jurisdiction:** India — **Digital Personal Data Protection Act, 2023 (DPDP Act 2023)** **`[VERIFY WITH OFFICIAL SOURCE]`**.
- **Potential Future Jurisdictions:** EU/UK (GDPR / PECR), US (CAN-SPAM, CCPA/CPRA), Canada (CASL) if targeting those markets later **`[VERIFY WITH OFFICIAL SOURCE]`**.

## 2. Data Minimization Principles
- Collect and store **business-level public data** (clinic name, public category, public business address, public clinic phone/website, technical website signals).
- Avoid ingesting personal mobile numbers, private emails of individual practitioners, or patient data under all circumstances.
- Never process clinical/health records or sensitive personal data (SPDI).
- Redact unnecessary contact details before constructing AI prompts.

## 3. Data Retention & Deletion Policy (Initial Defaults)
| Data Category | Proposed Default Retention | Action on Expiry / Request |
| :--- | :--- | :--- |
| Raw third-party API payloads / fetched HTML metadata | 90 days (or shorter if source ToS requires) | Purge raw payload; keep derived non-restricted signals |
| Canonical business records | Until user deletion or source-mandated TTL | Soft-delete then hard-purge on confirmed request |
| `do_not_contact` suppression entries | Minimal hash/ID retained to prevent re-contact | Document lawful basis & verify **`[VERIFY WITH OFFICIAL SOURCE]`** |
| AI usage ledger & spend records | 12 months (accounting/audit) | No prompt contents or PII stored |
| Security `audit_logs` | 12 months | Append-only, redacted of tokens/secrets/raw PII |
| Background job payloads | 30 days after terminal state | Purge payload JSON |

## 4. Third-Party Processors (Planned / Active)
| Processor | Role | Data Shared | Verification Status |
| :--- | :--- | :--- | :--- |
| Google Cloud SQL (PostgreSQL) | Managed relational database | Workspace records, metadata, redacted logs | `[VERIFY WITH OFFICIAL SOURCE]` region/DPA |
| Firebase Authentication (Google) | Identity & Google Sign-In | Account email, UID, auth metadata | `[VERIFY WITH OFFICIAL SOURCE]` DPA & MFA settings |
| Gemini API (`@google/genai`) | Primary AI synthesis (gated by `$0` default cap) | Compact structured business signals (no patient/private PII) | `[VERIFY WITH OFFICIAL SOURCE]` paid vs. free-tier training terms |
| OpenStreetMap / Overpass API | Discovery source (Phase 2) | Geographic bounding box / category query only | `[VERIFY WITH OFFICIAL SOURCE]` ODbL attribution & rate policy |
| Google Sheets API (Phase 4) | Manual CRM sync (client-side Bearer token) | Approved prospect summaries & outreach notes | `[VERIFY WITH OFFICIAL SOURCE]` OAuth scope verification |
| Telegram Bot API (Phase 6, optional) | Outbound alerts | Non-PII summary counts & budget warnings | `[VERIFY WITH OFFICIAL SOURCE]` privacy/bot terms |

## 5. Open Compliance Checks Before Commercial Launch
- Confirm India DPDP Act 2023 applicability to publicly available business contact data and notice/consent obligations **`[VERIFY WITH OFFICIAL SOURCE]`**.
- Confirm Google Places / Maps Platform caching and Sheets export prohibitions before implementing any Places adapter **`[VERIFY WITH OFFICIAL SOURCE]`**.
- Confirm data-training opt-out terms for every enabled AI provider tier before sending real prospect notes **`[VERIFY WITH OFFICIAL SOURCE]`**.
