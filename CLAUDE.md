# Lavender House Cleaning — booking system (API)

Read this first every session. Add a rule here whenever the owner corrects the same thing twice.

## How we work
- Plan first: for anything bigger than a small fix, write a one-paragraph plan and get the owner's OK before changing code.
- Never run anything against the live database without the owner's OK. Use `--local` for testing.
- Commit messages stay short and neutral. The owner's personal name, phone and email never appear in code or commits.

## Stack
- Cloudflare Worker (`wrangler.toml`, name `lavender-house-cleaning-api`) on the custom domain `api.lavenderhousecleaning.company`.
- Hono router (`src/index.js`), Prisma with the D1 adapter, database `lavender-house-cleaning-db` (schema in `prisma/`).
- Auth: JWT in an HTTP-only `token` cookie (`src/auth.js`, `src/middleware.js`). Roles: CUSTOMER, STAFF, ADMIN.
- Routes: `/api/auth`, `/api/bookings`, `/api/quiz` + `/api/apply`, `/api/staff/applicants`, `/api/staff/cleaners`, `/api/reviews`, `/api/staff/reports`, `/api/leads`, `/api/admin/lead-drafts`, `/health`.
- Email: `src/email.js` sends through Resend when `RESEND_API_KEY` is set; otherwise sends are skipped. Planned move to Cloudflare Email Sending (Workers binding).
- Lead intake (`src/leads.js`, `src/leadLogic.js`, `migrations/0001_create_leads.sql`): replies are stored as drafts and need the owner's approval; nothing is sent automatically. Admin routes use the `ADMIN_TOKEN` secret. Tests: `npm test`.

## Clients of this API
- Website repo `lavender-house-cleaning` (sends `notes` with estimate, slot and waitlist details; `area` may end with "(nearby area)" or "(coming-soon area)").
- Planned iOS/Android app (needs bearer-token auth in addition to the cookie).

## Business rules
- Company name is always "Lavender House Cleaning".
- Deposit is 50% of the estimate. Cleaners are 1099 contractors.
- Phone 442.588.0028 is being replaced; update `PHONE_DISPLAY` / `PHONE_TEL` in `src/email.js` when the new number arrives.
