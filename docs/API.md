# NextMillion Realty API

Base path: `/api`. JSON request/response bodies. Errors use `{ "error": { "code", "message", "details?" } }`. Public projections are estimates only and must retain their assumptions and disclaimer. Admin-console APIs are intentionally not part of this backend release.

## Existing APIs (PRD 5.1, 6.1–6.9)

| Endpoint | Purpose |
|---|---|
| `GET /home` | Homepage data |
| `GET /pricing-pulse`, `GET /data-sources` | Sourced market pricing and data-source details |
| `GET /projects/search?q=` | Project search for report form |
| `POST /report-requests` | Create report request and issue verification code |
| `POST /report-requests/:ref/verify` | Verify phone and determine free/paid eligibility |
| `POST /report-requests/:ref/resend-code` | Resend request verification code |
| `GET /report-requests/:ref` | Public request status |
| `GET /listings`, `GET /listings/filters` | Filtered/sorted project listings |
| `GET /listings/:slug`, `GET /projects/:slug` | Project detail |
| `GET /builders`, `GET /builders/:slug` | Builder directory and profile |
| `POST /builders/:slug/corrections` | Public correction/right-of-reply submission |
| `GET /score`, `GET /leaderboard` | Score methodology and public leaderboard |
| `GET /tools` | Tools hub |
| `GET /tools/compare?projects=slug-a,slug-b` or `?c=CODE` | Project comparison |
| `POST /tools/compare/share` | Create/reuse comparison share code |

## Added public/user APIs (PRD 6.10–6.17)

| Endpoint | Purpose / contract |
|---|---|
| `POST /tools/appreciation-calculator` | Body: `investment_amount`, `holding_period_years`, `conservative_rate_pct`, `base_rate_pct`, `optimistic_rate_pct`. Returns compound-growth values and gains; user rates are assumptions, not forecasts. |
| `GET /markets` | Public market list with latest sourced price, as-of date and stale flag |
| `GET /markets/:slug` | Market summary, complete sourced price history and published projects |
| `GET /magazine?page=1&page_size=12` | Published issue archive |
| `GET /magazine/issues/:slug` | Issue details and article index |
| `GET /magazine/articles/:slug` | Published article; premium content is returned as locked metadata, never body text |
| `POST /magazine/subscribe` | Email/phone subscription with explicit channel consent |
| `POST /magazine/copy-request` | Physical magazine copy enquiry |
| `GET /ask-the-founder?topic=&q=&page=&page_size=` | Published answers only; answer must be published and asker must have consented to publication |
| `POST /ask-the-founder/questions` | Submit a question for moderation |
| `POST /developers/audit-enquiries` | Separate Marketing Efforts Audit enquiry intake; has no scoring/rating access |
| `GET /sample-report` | Returns active `sample_report` config; 503 until a real sample is published |
| `GET /pages/:slug` | Generic published CMS-style page |
| `GET /methodology`, `GET /independence-policy`, `GET /about`, `GET /developers` | Convenience routes for public content pages |
| `GET /pricing` | Active `prices` config |
| `GET /legal/:slug` | `privacy`, `terms` or `disclaimer` page |
| `POST /auth/otp/request` | Body: `phone`, optional `name` for a new user, `user_type`, consent flags, `channel`, optional CAPTCHA token. Returns challenge ID. |
| `POST /auth/otp/verify` | Body: `challenge_id`, `phone`, `code`. Returns an opaque 30-day Bearer token once. |
| `GET /account/me`, `PATCH /account/me` | Authenticated profile and communication preferences |
| `GET /account/reports?page=&page_size=` | Authenticated report request history and published report metadata |
| `GET /account/reports/:reference` | Authenticated request status, status timeline and published report metadata |
| `GET /account/payments` | Authenticated payment/receipt history |
| `GET /account/comparisons`, `POST /account/comparisons`, `DELETE /account/comparisons/:id` | Saved comparison CRUD |
| `POST /account/logout` | Revoke current session |
| `DELETE /account` | Body: `{ "confirm": "DELETE" }`; revoke sessions and pseudonymise the account |

### Authentication

Send `Authorization: Bearer <token>` on `/account/*` routes. Phone OTP challenges expire after five minutes, allow at most five attempts, and have a per-phone send cap/cooldown. OTPs and session tokens are stored as HMAC hashes, not plaintext. Production requires WhatsApp Cloud API; console delivery is local development only.

### Public content data

- Micro-market prices require `price_points` linked to a `data_sources` record with `as_of` and freshness data.
- Magazine archive requires published `magazine_issues` and `articles` rows.
- Founder answers require an answered `founder_questions` row linked to a published `founder_answer` article and `consent_publish=true`.
- Public pages require a published `articles` row with `type='page'`; use slugs `methodology`, `independence-policy`, `about`, `developers`, `privacy`, `terms`, `disclaimer`.
- Sample report requires an active `config` key named `sample_report` containing reviewed public sample metadata. Do not point this at a private report PDF.
- Pricing requires active `config` key `prices`.

## Local setup

```bash
cp .env.example .env
# edit DATABASE_URL and generate OTP_SECRET
npm ci
npm run migrate
npm run seed
npm run dev
```

Run `npm run check` for JavaScript syntax checks and `npm test` for the automated suite. Tests require dependencies from `npm ci` and a PostgreSQL test database as configured in `test/helpers.js`.

See `ENV_SETUP.md` for deployment variables and `PRD_GAP_REVIEW.md` for explicit limitations and deferred work.
