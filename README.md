# Lavender House Cleaning — API

Backend for [lavendercleanco.com](https://lavendercleanco.com). Node + Express + Prisma + PostgreSQL. Provides customer accounts, staff/admin accounts, and a real bookings database for the static frontend at [github.com/Developer25CSS/lavender-house-cleaning](https://github.com/Developer25CSS/lavender-house-cleaning).

## Endpoints

```
POST   /api/auth/signup     create a customer account
POST   /api/auth/login      email+password -> httpOnly session cookie
POST   /api/auth/logout
GET    /api/auth/me

POST   /api/bookings        create a booking (guest or logged-in customer)
GET    /api/bookings        customer: own bookings. staff/admin: all bookings
PATCH  /api/bookings/:id    staff/admin only — update status
```

## Deploying on Render

1. Go to [dashboard.render.com](https://dashboard.render.com) → **New → PostgreSQL**. Create a free instance, copy its **Internal Database URL**.
2. **New → Web Service** → connect this GitHub repo.
   - Build command: `npm install && npm run build`
   - Start command: `npm start`
3. Under **Environment**, add:
   - `DATABASE_URL` — the Postgres Internal Database URL from step 1
   - `JWT_SECRET` — any long random string
   - `CORS_ORIGIN` — `https://lavendercleanco.com,https://developer25css.github.io`
   - `NODE_ENV` — `production`
4. Deploy. Render will run `npm run build` (which runs `prisma db push` to create the tables) then `npm start`.
5. Once live, create the first staff/admin login from the Render shell:
   ```
   npm run seed:staff -- --name="Your Name" --email=you@example.com --password=yourpassword --role=admin
   ```
6. Copy the Render service URL (e.g. `https://lavender-house-cleaning-api.onrender.com`) into `API_BASE` in the frontend's `assets/api.js`.

## Local development

```
npm install
cp .env.example .env   # fill in a local DATABASE_URL (Postgres or SQLite for quick testing)
npm run prisma:generate
npx prisma db push
npm run dev
```


## Lead intake (website inquiries)

Stores each website inquiry in D1 and writes Danielle's reply as a **draft** for the Founder & CEO to approve. Nothing is emailed to the customer automatically.

Tables: `leads` and `lead_reply_drafts` (`migrations/0001_create_leads.sql`, safe to re-run).

```
POST /api/leads                                 public (website origins only)
GET  /api/admin/lead-drafts[?status=...]        admin: pending_approval (default) | approved | rejected | all
POST /api/admin/lead-drafts/:id/approve         admin: marks the draft approved (does not send)
POST /api/admin/lead-drafts/:id/reject          admin: marks the draft rejected
```

**POST /api/leads** body (JSON). Required: `name`, `email`. Optional: `phone`, `zip`, `town`, `state`, `service` (`basic`, `standard`, `deep`, `move`, `airbnb`, `office`, `custom`), `bedrooms`, `bathrooms`, `sqft`, `addons` (list of ids: `oven`, `grout`, `fridge`, `cab`, `dishes`, `windows`, `laundry`, `garage`), `frequency` (`once`, `weekly`, `biweekly`, `monthly`), `luxury` (true/false), `message`, `source`. Leave the hidden `website` field empty (spam trap).
Response `201`: `{ ok, id, areaStatus, message, needsOwnerApproval }`, where `areaStatus` is `core`, `colorado`, `outside` or `unknown`. Errors: `400` (with `fields`), `403` (other origin), `413`, `429` (too many from one email in an hour), `500`.

**Admin routes** need `Authorization: Bearer <ADMIN_TOKEN>`. `ADMIN_TOKEN` is a Cloudflare secret (`npx wrangler secret put ADMIN_TOKEN`; for local runs put it in `.dev.vars`). If it is not set the admin routes return 503.

Optional variable: `STRIPE_DEPOSIT_URL` (defaults to the Stripe Payment Link used on the website's payment page).

Rules: the phone number in drafts comes from `PHONE_DISPLAY` in `src/email.js` (the same single value the emails use). Logs contain ids only. Custom quotes (luxury, 5+ bedrooms, offices over 2,000 sq ft, custom requests) get a holding reply and are flagged `needs_owner_approval`.

Local test: `npm run db:migrate:leads:local` then `npm run dev`; automated tests: `npm test` (Node 22.13+; uses an in-memory SQLite stand-in for D1).
