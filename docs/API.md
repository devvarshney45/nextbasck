# NextMillion Realty backend API (PRD pages 6.1 to 6.9)

Base path `/api`. JSON only. Errors always look like `{ "error": { "code", "message", "details?" } }`.
Money is in paise. Every projection payload carries `disclaimer`; rates are never presented as forecasts.

| PRD | Page | Endpoint | Notes |
|---|---|---|---|
| 5.1 | Pricing Pulse | `GET /pricing-pulse`, `GET /data-sources` | Sourced values only, each with as-of date; stale values are marked, never blanked or invented |
| 6.1 | Home | `GET /home` | Hero, six layers, featured listings, leaderboard teaser, tools, series, independence, free vs full, CTA. All from DB/config |
| 6.2 | Request report | `GET /projects/search?q=` | Searchable select; `free_text_allowed: true` |
| | | `POST /report-requests` | Creates request + lead, sends one-time code. Rate limited + CAPTCHA. Duplicate project request returns 409 with the existing reference |
| | | `POST /report-requests/:ref/verify` `{code}` | Verifies phone, grants free Report Lite once per verified number (DB-enforced), else returns `checkout` with price. Sends WhatsApp confirmation (email fallback) |
| | | `POST /report-requests/:ref/resend-code` | Cooldown and per-number cap |
| | | `GET /report-requests/:ref` | Confirmation page data, no personal details |
| 6.3 | Listings | `GET /listings` | Filters `q, micro_market, developer, status, grade, budget`; sort `appreciation` (default, base case desc) or `score`; paginated. Order always from the model, no boost field exists |
| | | `GET /listings/filters` | Filter options with counts |
| 6.4 | Project detail | `GET /listings/:slug` (alias `/projects/:slug`) | Free summary only: RERA link, builder, benchmark, six layers, scenarios, risk flags, sources, related |
| 6.5 | Builders | `GET /builders`, `GET /builders/:slug` | Unrated builders show "not rated", no invented numbers; facts carry sources |
| | | `POST /builders/:slug/corrections` | Right of reply, stored for review |
| 6.6 | Score | `GET /score` | Weights, bands and copy read from versioned config |
| 6.7 | Leaderboard | `GET /leaderboard` | Filters `grade, micro_market`; sort `score, trend, name, updated`; trend only from real score changes |
| 6.8 | Tools hub | `GET /tools` | |
| 6.9 | Compare | `GET /tools/compare?projects=a,b[,c,d]` or `?c=CODE` | 2 to 4 projects; builder, score, layers, price per sq ft, RERA, projection range; `printable: true` |
| | | `POST /tools/compare/share` `{projects}` | Returns `code` and `url`; the same set reuses the same code; link shows live numbers |

## Run locally

```
cp .env.example .env     # set OTP_SECRET
npm install
npm run migrate && npm run seed   # seed loads clearly labelled DEMO data, refused in production
npm start
npm test                          # needs Postgres and a nextmillion_test database
```

Production seeding: `npm run seed -- --config-only`.

## Not in 6.1 to 6.9 (later PRD phases)

Razorpay checkout and webhooks (7.3), accounts and dashboard (6.17), admin console and 2FA (12), appreciation calculator (6.10), micro-market pages (6.11), magazine, Ask the Founder, developer audit, CMS pages.
The request flow already returns the `checkout` price block so the payment step can plug in.
