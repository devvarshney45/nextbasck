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
| `/robots.txt` | `GET` | Crawler rules blocking user accounts; links to sitemap. (Served at root and `/api/robots.txt`). |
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

## 3. Local Setup & Verification

### CMS staff sign-in

The CMS has one configured staff account. In PowerShell 7, generate its password hash from the backend folder.

```powershell
Read-Host 'CMS password' -MaskInput | node scripts/hashCmsPassword.js
```

Set these in the backend environment. Use the exact admin site origin with no trailing slash.

```dotenv
CMS_ADMIN_EMAIL=admin@example.com
CMS_ADMIN_PASSWORD_HASH=<output from the hash command>
CMS_ADMIN_ORIGIN=http://localhost:5173
```

The backend applies migrations on startup. Use the CMS frontend's same-origin `/api` proxy and an HTTPS origin in production. Leave all three values unset to disable CMS sign-in. Changing the configured email or password hash invalidates earlier sessions after restart.

| Method and path | Contract |
|---|---|
| `POST /api/cms/auth/login` | Accepts JSON with `email` and `password`. Returns `{ user: { email } }` and sets an HttpOnly session cookie valid for eight hours. Invalid credentials return 401. |
| `GET /api/cms/auth/session` | Returns the signed-in user, or 401. |
| `POST /api/cms/auth/logout` | Revokes the session, clears the cookie, and returns 204. |

The browser sends the configured `Origin` on sign-in and sign-out. Mount `requireCmsSession` on future protected CMS routes and `requireCmsOrigin` on their writes.

```bash
# 1. Environment configuration
cp .env.example .env
# Configure DATABASE_URL (e.g. postgres://nextmillion:nextmillion@localhost:5432/nextmillion)

# 2. Database migrations and seeding
npm run migrate
npm run seed

# 3. Syntax checks
npm run check

# 4. Automated test suite
npm test

# 5. Standalone system maintenance runner
npm run maintenance

# 6. Run development server
npm run dev
```
