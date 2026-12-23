# Lavender House Cleaning — booking system (API)

Read this first every session. Add a rule here whenever the owner corrects the same thing twice.

## How we work
- Plan first: for anything bigger than a small fix, write a one-paragraph plan and get the owner's OK before changing code.
- Never run anything against the live database without the owner's OK. Use `--local` for testing.
- Commit messages stay short and neutral. The owner's personal name, phone and email never appear in code or commits.

## Stack
- Cloudflare Worker (`wrangler.toml`, name `lavender-house-cleaning-api`) on the custom domain `api.lavenderhousecleaning.company`.
- Hono router (`src/index.js`), Prisma with the D1 adapter, database `lavender-house-cleaning-db` (schema in `prisma/`).
- Auth: JWT in an HTTP-only `token` cookie (`src/auth.js`, `src/middleware.js`). Roles: CUSTOMER, STAFF, ADMIN. `/api/auth/forgot` emails a 1-hour, one-time reset link from info@ and always gives the same answer; a new password ends every older login.
- Routes: `/api/auth`, `/api/bookings`, `/api/quiz` + `/api/apply`, `/api/staff/applicants`, `/api/staff/cleaners`, `/api/reviews`, `/api/staff/reports`, `/health`.
- Contractors: `src/contractors.js` (`/api/contractor`, `/api/staff/contractors`), raw D1 tables in `src/contractors-schema.js`, created when the owner first publishes the agreement. Flow: test, owner approval, Stripe Identity check, read and sign, owner countersigns. After the ID check they say whether they sign as a person or a company; `{{CONTRACTOR}}`, `{{START}}` and `{{END}}` in the agreement text fill in from that. Private links work for 24 hours (owner's rule). Needs the `STRIPE_IDENTITY_KEY` secret. The agreement text is confidential: it is saved from the dashboard into the database and never goes in this repo. Contractors must always be able to save or print it (C.R.S. 24-71.3-108).
- Client and crew safety (owner's rule, Dec 2026, "nothing blind, everything must be verified"): `src/safety.js` with raw D1 tables `VisitSafety` and `CrewCheck`. A visit can't be CONFIRMED or given a cleaner until the client's ID is verified (Stripe Identity, or in person / video recorded by the owner), and a cleaner can't be assigned until the owner records their ID and background check. Only ADMIN approves, assigns or sees applicants, cleaners and reports. Crew see only their own approved visits and never the client's code or email. Check-in needs the client's door code (5 tries). Help alerts and late check-outs (`VISIT_ALERT_HOURS`, checked every 10 minutes) email info@. ID images and numbers never enter this system; Stripe erases images after 90 days. Contractor logins (Dec 2026): when the owner countersigns, `giveLogin` in `src/contractors.js` makes a STAFF login (table `ContractorLogin` links it to the application) and emails a set-password link that works for 2 hours (owner's rule); "Send Login" on their card resends it. Never reuse an existing account with the same email. Contractors get no discipline notes and no WARNED status (independent businesses). One login per signed contractor; each other person who enters a home must be cleared too. Always offer the in-person or video check (C.R.S. 6-1-1314), treat every client the same, no location tracking, never log codes or tokens. `src/identity.js` is shared with contractors. `/api/verify/status` says on, off or problem (public, no personal data); the owner tests the real check on herself from the dashboard (`/api/staff/safety/test`).
- Leads, applications, reviews (owner turned on Dec 23, 2026): `src/leads.js` (`/api/questions`, `/api/staff/leads`, `/api/brief`), `src/hiring.js` (application questions and match score), `src/client-reviews.js`. Raw D1 tables made on first use. Replies are drafts until the owner sends them; no second price list. The match score never turns anyone down. Reviews are left out only for the listed reasons, never for stars. `/api/brief` gives Grok counts only (never names or details) and needs the `BRIEF_KEY` secret (24+ characters).
- Email (owner's choice, Dec 2026): everything sends through her two IONOS mailboxes with `src/smtp.js` (smtp.ionos.com, encrypted port 465). info@ sends booking emails, newhire@ sends hiring and contractor emails. Secrets `INFO_MAIL_PASSWORD` and `NEWHIRE_MAIL_PASSWORD` are typed into Cloudflare by the owner only; a mailbox without its password skips its emails. The dashboard's Emails tab (`/api/staff/email`, owner only) shows what is on and sends tests to the mailboxes themselves. Never log addresses or passwords. Visitor text in customer emails goes through `plain()` (no links).

## Clients of this API
- Website repo `lavender-house-cleaning` (sends `notes` with estimate, slot and waitlist details; `area` may end with "(nearby area)" or "(coming-soon area)").
- Planned iOS/Android app (needs bearer-token auth in addition to the cookie).

## Business rules
- Company name is always "Lavender House Cleaning".
- Deposit is 50% of the estimate. Cleaners are hired directly (Careers page) or contract with us as 1099 businesses (partner page).
- Phone 442.588.0028 is being replaced; update `PHONE_DISPLAY` / `PHONE_TEL` in `src/email.js` when the new number arrives.
