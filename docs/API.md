# NextMillion Realty API Specification

Base path: `/api`. JSON request/response bodies. Errors follow `{ "error": { "code", "message", "details?" } }`. Public projections are mathematical estimates and strictly retain assumptions and disclaimers.

---

## 1. Public & Customer APIs (PRD Sections 5.1, 6.1–6.17, 14)

### 1.1 Discovery, Rankings & Content (PRD 5.1, 6.1, 6.3–6.7)

| Endpoint | Method | Purpose & Contract |
|---|---|---|
| `/home` | `GET` | Homepage payload: featured listings (derived strictly from model rankings), pricing pulse ticker, methodology highlights, and magazine previews. |
| `/pricing-pulse` | `GET` | Micro-market pricing ticker with sourced data, as-of dates, and freshness indicators (`stale: true/false`). |
| `/data-sources` | `GET` | Reputable data source directory with refresh schedules and terms of use notes. |
| `/listings` | `GET` | Filtered and sorted project catalog. Sort defaults strictly to model base appreciation or score. |
| `/listings/filters` | `GET` | Available facets: micro-markets, builders, status, grade bands, and budget ranges. |
| `/listings/:slug` | `GET` | Comprehensive project dossier: scores, layer breakdowns, evidence summaries, projections, and delivery records. |
| `/projects/:slug` | `GET` | Alias for project details. |
| `/projects/search?q=` | `GET` | Autocomplete prefix and free-text search for the report request form. |
| `/builders` | `GET` | Developer directory with headquarters, RERA IDs, and aggregate delivery track records. |
| `/builders/:slug` | `GET` | Developer profile with active projects, layer scores, and delivery history. |
| `/builders/:slug/corrections` | `POST` | Public right-of-reply and correction intake form (PRD Section 15). |
| `/score` | `GET` | NextMillion Score methodology, layer weights, band thresholds, and calculation formula. |
| `/leaderboard` | `GET` | Deterministic leaderboard of top-ranked Gurgaon projects. |

### 1.2 Tools & Intelligence (PRD 6.8–6.11)

| Endpoint | Method | Purpose & Contract |
|---|---|---|
| `/tools` | `GET` | Directory of available tools and descriptions. |
| `/tools/compare?projects=a,b` or `?c=CODE` | `GET` | Side-by-side comparison matrix of 2 to 4 projects. |
| `/tools/compare/share` | `POST` | Generates a persistent shareable comparison code (`c`). |
| `/tools/appreciation-calculator` | `POST` | Compound annual growth rate calculator. Body: `investment_amount`, `holding_period_years`, `conservative_rate_pct`, `base_rate_pct`, `optimistic_rate_pct`. Illustrative only; rates are explicitly user assumptions, not forecasts. |
| `/markets` | `GET` | Active micro-markets list with latest sourced price per sq ft and freshness flag. |
| `/markets/:slug` | `GET` | Deep micro-market intelligence page: price history trend, infrastructure notes, and projects. |

### 1.3 Magazine, Q&A, Developers & CMS Pages (PRD 6.12–6.16)

| Endpoint | Method | Purpose & Contract |
|---|---|---|
| `/magazine` | `GET` | Magazine archive and issue directory with pagination. |
| `/magazine/issues/:slug` | `GET` | Issue details and article TOC. |
| `/magazine/articles/:slug` | `GET` | Full article content. Premium articles return teaser metadata without body. |
| `/magazine/subscribe` | `POST` | Newsletter and WhatsApp subscription with explicit opt-in consent. |
| `/magazine/copy-request` | `POST` | Request a physical print edition of a magazine issue. |
| `/ask-the-founder` | `GET` | Public Q&A feed containing only moderated and published answers where the asker consented to publication. |
| `/ask-the-founder/questions` | `POST` | Ask a question for the founder with consent flags and topic categorization. |
| `/developers/audit-enquiries` | `POST` | Developer Marketing Efforts Audit enquiry intake. Strict Chinese Wall separation from ratings. |
| `/sample-report` | `GET` | Public sample report preview and metadata. |
| `/sample-report/download` | `GET` | Downloadable sample report PDF gated by optional email capture. |
| `/pages/:slug` | `GET` | CMS content page (`methodology`, `independence-policy`, `about`, `developers`). |
| `/methodology`, `/independence-policy`, `/about`, `/developers` | `GET` | Direct aliases for core company pages. |
| `/pricing` | `GET` | Tier pricing configuration (free Report Lite, paid full report, corporate tiers). |
| `/legal/:slug` | `GET` | Legal policies (`terms`, `privacy`, `disclaimer`). |

### 1.4 Search Engine Optimization (PRD Section 14)

| Endpoint | Method | Purpose & Contract |
|---|---|---|
| `/sitemap.xml` | `GET` | Dynamic XML sitemap indexing all published projects, builders, markets, articles, and core routes with `lastmod`, `changefreq`, and `priority`. (Served at root and `/api/sitemap.xml`). |
| `/robots.txt` | `GET` | Crawler rules blocking admin console and user accounts; links to sitemap. (Served at root and `/api/robots.txt`). |
| `/seo/structured-data` | `GET` | Schema.org JSON-LD structured data for `organization`, `project`, and `article`. |

---

## 2. Report Request, Payments & User Account APIs (PRD Sections 6.2, 6.17, 7.1–7.4)

### 2.1 Report Lifecycle & Verification (PRD 6.2, 7.1, 7.2)

| Endpoint | Method | Purpose & Contract |
|---|---|---|
| `/report-requests` | `POST` | Submit report card request (`project_slug` or free-text `project_name_text`, `name`, `phone`, `email`). Issues 6-digit WhatsApp/SMS OTP. |
| `/report-requests/:ref/verify` | `POST` | Verify 6-digit OTP code. Determines eligibility: first verified request gets free Report Lite (`status: in_research`); subsequent requests transition to `awaiting_payment`. |
| `/report-requests/:ref/resend-code`| `POST` | Resend verification code (subject to rate limiting and cooldown). |
| `/report-requests/:ref` | `GET` | Public request status and non-PII confirmation details. |

### 2.2 Razorpay Payments & Invoicing (PRD 7.3, Section 11)

| Endpoint | Method | Purpose & Contract |
|---|---|---|
| `/payments/create-order` | `POST` | Creates Razorpay order for paid reports. Body: `reference`, optional `billing_details` (GSTIN, address). |
| `/payments/verify` | `POST` | Verifies Razorpay HMAC signature (`razorpay_order_id`, `razorpay_payment_id`, `razorpay_signature`), transitions request to `in_research`, and generates receipt & GST invoice. |
| `/payments/webhook` | `POST` | Server-side Razorpay webhook handler for `payment.captured`, `payment.failed`, and `refund.processed`. |

### 2.3 User Dashboard & Authentication (PRD 6.17)

| Endpoint | Method | Purpose & Contract |
|---|---|---|
| `/auth/otp/request` | `POST` | Request phone OTP for user login/signup. |
| `/auth/otp/verify` | `POST` | Verify phone OTP; returns 30-day Bearer session token. |
| `/auth/magic-link/request` | `POST` | Request passwordless email sign-in link. |
| `/auth/magic-link/verify` | `POST` | Verify magic link token; returns 30-day Bearer session token. |
| `/account/me` | `GET`, `PATCH`| Read or update user profile, communication preferences, and WhatsApp consent. |
| `/account/reports` | `GET` | Paginated history of requested report cards with status and published report metadata. |
| `/account/reports/:ref` | `GET` | Detailed request dossier with status timeline. |
| `/account/reports/:ref/download`| `GET` | Secure, time-expiring download link or direct stream of the delivered report PDF. |
| `/account/payments` | `GET` | User payment receipts and GST invoices. |
| `/account/payments/:id/invoice`| `GET` | Detailed GST invoice breakdown (CGST/SGST/IGST). |
| `/account/comparisons` | `GET`, `POST`| Manage saved project comparisons. |
| `/account/comparisons/:id` | `DELETE`| Remove a saved comparison. |
| `/account/logout` | `POST` | Revoke active user session. |
| `/account` | `DELETE` | Indian DPDP Act compliant account deletion; revokes sessions and anonymizes PII. |

---

## 3. Admin Console APIs (PRD Section 12, Modules 1–11)

Base path: `/api/admin`. All routes require authentication via `Authorization: Bearer <admin_session_token>`.

### 3.1 Role-Based Access Control (RBAC) Matrix (PRD Section 12 & 15)

| Role | Permitted Modules & Capabilities | Chinese Wall Restrictions |
|---|---|---|
| **Founder** | Full unrestricted access to all 11 modules, system maintenance, and user management. | Permitted across all queues. |
| **Analyst** | Research workspace (scores, evidence, projections), Reports queue, Listings & Data Sources. | **Strictly blocked** from Developer Audit enquiries queue (`/api/admin/developer-audits`). |
| **Editor** | Magazine issues, articles publication, and Founder Q&A moderation. | Blocked from research and payments. |
| **Support** | Requests queue triage, notes, and general customer enquiries queue. | Blocked from ratings and developer audits. |

### 3.2 Module 0: Admin Authentication & 2FA (PRD Section 12 & 15)

| Endpoint | Method | Roles | Purpose & Contract |
|---|---|---|---|
| `/admin/auth/login` | `POST` | Public | Step 1: Submit `email` and `password`. Validates PBKDF2/SHA-512 credentials and issues 6-digit 2FA challenge via email/WhatsApp. Returns `202 Accepted` with `challenge_id`. |
| `/admin/auth/2fa` | `POST` | Public | Step 2: Submit `challenge_id` and 6-digit `code`. Returns 12-hour Admin Bearer token. |
| `/admin/auth/me` | `GET` | Any Admin | Read active staff profile, role, and session expiration. |
| `/admin/auth/logout` | `POST` | Any Admin | Revoke admin session. |

### 3.3 Module 1: Requests Queue (PRD Section 12 Module 1)

| Endpoint | Method | Roles | Purpose & Contract |
|---|---|---|---|
| `/admin/requests` | `GET` | Founder, Support, Analyst | Filter requests by status, search reference/project, or view assigned queue. |
| `/admin/requests/:id` | `GET` | Founder, Support, Analyst | Detailed request dossier, user contact, status timeline, and payment history. |
| `/admin/requests/:id/assign` | `POST` | Founder, Support, Analyst | Assign or reassign request to an analyst staff member. |
| `/admin/requests/:id/status` | `POST` | Founder, Support, Analyst | Transition request status (`in_research`, `in_review`, `ready`, `delivered`, `closed`). |
| `/admin/requests/:id/notes` | `POST` | Founder, Support, Analyst | Append internal staff triage and research notes. |
| `/admin/requests/:id/free-exception`| `POST`| Founder, Support | Grant an administrative free report waiver with required justification reason. Audited in `audit_log`. |

### 3.4 Module 2: Research Workspace & Maker-Checker (PRD Section 12 Module 2)

| Endpoint | Method | Roles | Purpose & Contract |
|---|---|---|---|
| `/admin/research/:subjectType/:subjectId/evidence` | `GET`, `POST` | Analyst, Founder | View or record verified evidence items with mandatory `source_id`, `as_of` date, and excerpt. |
| `/admin/research/:subjectType/:subjectId/evidence/:id`| `PUT`, `DELETE`| Analyst, Founder | Update or remove evidence items. |
| `/admin/research/:subjectType/:subjectId/layer-scores`| `GET`, `POST` | Analyst, Founder | View or save draft layer scores (0–100). |
| `/admin/research/:subjectType/:subjectId/preview` | `GET` | Analyst, Founder | Compute deterministic score preview from drafts without writing to production scores. |
| `/admin/research/:subjectType/:subjectId/publish` | `POST` | Analyst, Founder | **Maker-Checker gate**: Approves and publishes layer scores. Requires a distinct reviewer (`reviewed_by !== created_by`). Triggers score recomputation and audit logging. |
| `/admin/research/projects/:id/projections` | `GET`, `POST` | Analyst, Founder | View or update conservative, base, and optimistic appreciation projections. |

### 3.5 Module 3: Reports Queue & Delivery (PRD Section 12 Module 3)

| Endpoint | Method | Roles | Purpose & Contract |
|---|---|---|---|
| `/admin/reports` | `GET` | Analyst, Founder | View report preparation queue and generated artifacts. |
| `/admin/reports/generate` | `POST` | Analyst, Founder | Compile and render Report Lite or Full PDF report from vetted data and templates. |
| `/admin/reports/:id/ready` | `POST` | Analyst, Founder | Mark report as reviewed and ready for client delivery. |
| `/admin/reports/:id/deliver` | `POST` | Analyst, Founder | Dispatch delivered report to customer via WhatsApp and authenticated email. Transitions request to `delivered`. |

### 3.6 Module 4: Listings & Builder Catalog (PRD Section 12 Module 4)

*Strict PRD Section 6.3 & 12 compliance*: Manual rank overrides (`rank`, `boost`, `priority`, `weight`) are strictly forbidden and rejected with `400 RANK_OVERRIDE_FORBIDDEN`.

| Endpoint | Method | Roles | Purpose & Contract |
|---|---|---|---|
| `/admin/catalog/projects` | `POST` | Analyst, Founder | Create new project with builder, micro-market, RERA details, launch/possession dates, and pricing. |
| `/admin/catalog/projects/:id` | `PUT` | Analyst, Founder | Update project metadata. Rejects rank override attempts. |
| `/admin/catalog/developers` | `POST` | Analyst, Founder | Create developer record with RERA IDs and headquarters. |
| `/admin/catalog/developers/:id` | `PUT` | Analyst, Founder | Update developer metadata. |
| `/admin/catalog/delivery-records`| `POST` | Analyst, Founder | Log builder delivery history (on-time, delayed, stalled). |
| `/admin/catalog/micro-markets` | `POST` | Analyst, Founder | Create micro-market record with geography and boundaries. |
| `/admin/catalog/micro-markets/:id`| `PUT` | Analyst, Founder | Update micro-market summary and boundaries. |

### 3.7 Module 5: Data Sources & Pricing Pulse (PRD Section 12 Module 5)

| Endpoint | Method | Roles | Purpose & Contract |
|---|---|---|---|
| `/admin/data-sources` | `GET`, `POST` | Analyst, Founder | Manage reputable data feeds, refresh intervals, and freshness windows. |
| `/admin/data-sources/:id` | `PUT` | Analyst, Founder | Update data source credentials and record execution success. |
| `/admin/data-sources/price-points` | `GET`, `POST` | Analyst, Founder | View price points or insert verified manual price points with mandatory `source_id` and `as_of` date. |
| `/admin/data-sources/freshness-report`| `GET` | Analyst, Founder | Audit report of market freshness, detecting stale markets or unsourced prices. |

### 3.8 Module 6: Content & Moderation (PRD Section 12 Module 6)

| Endpoint | Method | Roles | Purpose & Contract |
|---|---|---|---|
| `/admin/content/magazine/issues` | `GET`, `POST` | Editor, Founder | Create and manage magazine editions. |
| `/admin/content/magazine/issues/:id`| `PUT` | Editor, Founder | Update issue, access level, and publication status. |
| `/admin/content/articles` | `GET`, `POST` | Editor, Founder | Author magazine articles, market notes, and CMS pages. |
| `/admin/content/articles/:id` | `PUT` | Editor, Founder | Edit article and transition `status` (`draft`, `published`, `archived`). |
| `/admin/content/founder-questions` | `GET` | Editor, Founder | Founder Q&A moderation queue. |
| `/admin/content/founder-questions/:id/answer`| `POST`| Editor, Founder | Answer question, link to published article, and optionally notify asker. |
| `/admin/content/founder-questions/:id/reject`| `POST`| Editor, Founder | Reject inappropriate or off-topic questions. |

### 3.9 Module 7: Enquiries & Independence Policy (PRD Section 12 Module 7 & Section 15)

| Endpoint | Method | Roles | Purpose & Contract |
|---|---|---|---|
| `/admin/enquiries` | `GET` | Support, Founder | General customer enquiries queue (magazine copies, general contact). |
| `/admin/enquiries/:id` | `PATCH` | Support, Founder | Update enquiry triage status and assign staff notes. |
| `/admin/developer-audits` | `GET` | Founder Only | **Chinese Wall Separation**: Developer Marketing Efforts Audit queue. Blocked from ratings analysts. |
| `/admin/developer-audits/:id` | `PATCH` | Founder Only | Manage developer audit engagements and triage. |

### 3.10 Module 8: Scoring Configuration (PRD Section 12 Module 8 & Section 9)

| Endpoint | Method | Roles | Purpose & Contract |
|---|---|---|---|
| `/admin/config/versions` | `GET` | Founder | Inspect complete version history of scoring weights and grade bands. |
| `/admin/config/:key/publish` | `POST` | Founder | Versioned configuration publishing. Validates sum of layer weights and band minimums. Logs audit event. |
| `/admin/config/recompute-all` | `POST` | Founder | Recomputes all published project and builder scores against active configuration. Idempotent and deterministic. |

### 3.11 Module 9: Payments & Gateway Refunds (PRD Section 12 Module 9)

| Endpoint | Method | Roles | Purpose & Contract |
|---|---|---|---|
| `/admin/payments` | `GET` | Founder | Comprehensive ledger of client payments, receipts, and order statuses. |
| `/admin/payments/:id` | `GET` | Founder | Detailed transaction record with full GST invoice breakdown. |
| `/admin/payments/:id/refund` | `POST` | Founder | Trigger gateway refund via Razorpay API. Updates payment record and audits transaction. |

### 3.12 Module 10: Operational Analytics (PRD Section 12 Module 10)

| Endpoint | Method | Roles | Purpose & Contract |
|---|---|---|---|
| `/admin/analytics/dashboard` | `GET` | Founder, Analyst | Executive metrics: conversion funnel (request -> verify -> paid), revenue, average turnaround times, and market coverage freshness. |

### 3.13 Module 11: Audit Logs (PRD Section 12 Module 11)

| Endpoint | Method | Roles | Purpose & Contract |
|---|---|---|---|
| `/admin/audit-logs` | `GET` | Founder | Searchable system audit log. Filter by `actor`, `action`, `entity`, or date range. |

### 3.14 System Operations & Maintenance (PRD Section 15 & Acceptance Criteria 13)

| Endpoint | Method | Roles | Purpose & Contract |
|---|---|---|---|
| `/admin/system/health` | `GET` | Any Admin | Database connection pool diagnostics, active table entity counters, and data source health. |
| `/admin/system/maintenance` | `POST` | Founder Only | Automated data retention cleanup: purges expired auth challenges, 2FA challenges, expired user/admin sessions (>30 days), and old OTP challenges. Audited in `audit_log`. |

---

## 4. Local Setup & Verification

```bash
# 1. Environment configuration
cp .env.example .env
# Configure DATABASE_URL (e.g. postgres://nextmillion:nextmillion@localhost:5432/nextmillion)

# 2. Database migrations and admin seeding
npm run migrate
npm run seed

# 3. Syntax checks
npm run check

# 4. Automated test suite (107 unit, integration, and security tests)
npm test

# 5. Standalone system maintenance runner
npm run maintenance

# 6. Run development server
npm run dev
```

Seeded test admin accounts for development and testing:
- **Founder**: `founder@nextmillion.test` / `FounderPass123!` (Role: `founder`)
- **Analyst**: `analyst@nextmillion.test` / `AnalystPass123!` (Role: `analyst`)
- **Reviewer**: `reviewer@nextmillion.test` / `ReviewerPass123!` (Role: `analyst`)
- **Editor**: `editor@nextmillion.test` / `EditorPass123!` (Role: `editor`)
- **Support**: `support@nextmillion.test` / `SupportPass123!` (Role: `support`)
