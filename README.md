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


## Client and business reviews (moderated)

Visitors can submit a review; the Founder & CEO decides what is published. Every submission is stored as `pending`. Only `approved` reviews are returned publicly, and the reviewer's email is never returned by the public route. Nothing can edit review text (there is no such route, and a database trigger blocks it).

Table: `reviews` (`migrations/0004_reviews.sql`, safe to re-run).

```
POST /reviews                          public (website origins only)
GET  /reviews                          public: approved reviews only, newest first, no email
GET  /admin/reviews[?status=...]       admin: pending (default) | approved | rejected | all
POST /admin/reviews/:id/approve        admin: publish
POST /admin/reviews/:id/reject         admin: hide, optional {"reason": "..."} (private, never shown)
```

**POST /reviews** body (JSON): `name` (2-80), `townOrCompany` (optional, up to 100), `clientType` (`home` or `business`), `rating` (1-5), `body` (10-1,500 characters), `email` (private). Leave the hidden `website` field empty (spam trap). Response `201`: `{ ok, message }`. Errors: `400` (with `fields`), `403` (other origin), `413`, `429` (2 per email per day, 60 per hour overall, 300 waiting), `500`.

**Admin routes** need `Authorization: Bearer <ADMIN_TOKEN>` (same secret as the lead drafts; `503` if it is not set). Logs contain ids only. The older `/api/reviews` route is the cleaner rating tied to a booking and is unchanged.

Local test: `npm run db:migrate:reviews:local` then `npm run dev`; automated tests: `npm test` (Node 22.13+, in-memory SQLite stand-in for D1).
