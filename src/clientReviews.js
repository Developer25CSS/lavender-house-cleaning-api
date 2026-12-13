// Client and business reviews, moderated by the Founder & CEO.
//   POST /reviews                        public, from the website form (always stored as pending)
//   GET  /reviews                        public: approved reviews only, newest first, no email
//   GET  /admin/reviews?status=pending   admin: list reviews (pending | approved | rejected | all)
//   POST /admin/reviews/:id/approve      admin: publish a review
//   POST /admin/reviews/:id/reject       admin: hide a review, optional { "reason": "..." } (kept private)
//
// Uses the D1 binding directly (env.DB). Table is in migrations/0004_reviews.sql.
// Nothing is published without the Founder & CEO's approval, and there is no route that
// edits review text. Never log names, emails or review text; log ids only.
// (The older src/reviews.js and /api/reviews are the cleaner ratings tied to bookings.)

import { Hono } from "hono";

export const publicReviewRoutes = new Hono();
export const adminReviewRoutes = new Hono();

const MAX_BODY_BYTES = 10000;
const MAX_PER_EMAIL_PER_DAY = 2;
const MAX_PER_HOUR_TOTAL = 60;
const MAX_PENDING = 300;
const CLIENT_TYPES = ["home", "business"];
const THANKS = "Thank you! Your review has been received and will appear once it's been reviewed by our team.";

// ---------- helpers ----------

function str(v, max) {
  if (v == null) return null;
  const s = String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").replace(/[ \t]+/g, " ").trim();
  return s ? s.slice(0, max) : null;
}

async function digest(s) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}

// Constant-time comparison (compares fixed-length hashes).
async function tokenMatches(given, expected) {
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function allowedOrigins(env) {
  return (env.CORS_ORIGIN || "").split(",").map((s) => s.trim()).filter(Boolean);
}

function isoAgo(ms) {
  return new Date(Date.now() - ms).toISOString().replace(/\.\d+Z$/, "Z");
}

// ---------- POST /reviews ----------

publicReviewRoutes.post("/", async (c) => {
  const origin = c.req.header("Origin");
  if (origin && !allowedOrigins(c.env).includes(origin)) {
    return c.json({ error: "Origin not allowed" }, 403);
  }

  const declared = Number(c.req.header("Content-Length") || 0);
  if (declared > MAX_BODY_BYTES) return c.json({ error: "Request too large" }, 413);
  let raw;
  try {
    raw = await c.req.json();
  } catch {
    return c.json({ error: "Send a JSON body" }, 400);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return c.json({ error: "Send a JSON body" }, 400);

  // Honeypot: a hidden "website" field that people never fill in. Bots do.
  // Reply with a normal-looking success and store nothing.
  if (raw.website || raw.hp) return c.json({ ok: true, message: THANKS }, 201);

  const errors = {};
  const name = str(raw.name, 80);
  const townOrCompany = str(raw.townOrCompany ?? raw.town_or_company, 100);
  const clientType = str(raw.clientType ?? raw.client_type, 20);
  const email = str(raw.email, 254);
  const body = str(raw.body, 1500);
  const rating = raw.rating == null || raw.rating === "" ? null : Number(raw.rating);

  if (!name || name.length < 2) errors.name = "Please enter your name";
  if (!clientType || !CLIENT_TYPES.includes(clientType)) errors.clientType = "Please choose Home client or Business client";
  if (!(Number.isInteger(rating) && rating >= 1 && rating <= 5)) errors.rating = "Please choose a star rating from 1 to 5";
  if (!body || body.length < 10) errors.body = "Please tell us a little about your experience (at least 10 characters)";
  if (raw.body != null && String(raw.body).trim().length > 1500) errors.body = "Please keep your review to 1,500 characters or fewer";
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) errors.email = "Please enter a valid email address";
  if (Object.keys(errors).length) return c.json({ error: "Please check the highlighted fields", fields: errors }, 400);

  const db = c.env.DB;

  // Basic rate limiting from stored reviews (no IP addresses are kept): a couple of
  // reviews per email per day, a global hourly cap, and a cap on the waiting list.
  // Add a Cloudflare rate-limiting rule on this path for stronger protection.
  const emailKey = email.toLowerCase();
  const perEmail = await db.prepare('SELECT COUNT(*) AS n FROM "reviews" WHERE "email" = ? AND "created_at" >= ?').bind(emailKey, isoAgo(86400 * 1000)).first();
  const perHour = await db.prepare('SELECT COUNT(*) AS n FROM "reviews" WHERE "created_at" >= ?').bind(isoAgo(3600 * 1000)).first();
  const pending = await db.prepare('SELECT COUNT(*) AS n FROM "reviews" WHERE "status" = \'pending\'').first();
  if ((perEmail?.n || 0) >= MAX_PER_EMAIL_PER_DAY || (perHour?.n || 0) >= MAX_PER_HOUR_TOTAL || (pending?.n || 0) >= MAX_PENDING) {
    return c.json({ error: "We already have your review. Thank you! Please try again in a little while." }, 429);
  }

  const id = crypto.randomUUID();
  try {
    // status is always 'pending' here, whatever the request says.
    await db.prepare(
      'INSERT INTO "reviews" ("id","name","town_or_company","client_type","rating","body","email","status") VALUES (?,?,?,?,?,?,?,\'pending\')'
    ).bind(id, name, townOrCompany, clientType, rating, body, emailKey).run();
  } catch (err) {
    console.error("[reviews] store failed id=" + id + " " + (err && err.name));
    return c.json({ error: "We could not save your review just now. Please try again in a little while." }, 500);
  }

  console.log("[reviews] received id=" + id);
  return c.json({ ok: true, message: THANKS }, 201);
});

// ---------- GET /reviews (public: approved only, never the email) ----------

publicReviewRoutes.get("/", async (c) => {
  const limit = Math.min(Math.max(Number(c.req.query("limit")) || 50, 1), 100);
  const { results } = await c.env.DB.prepare(
    'SELECT "id","name","town_or_company","client_type","rating","body","created_at" FROM "reviews" WHERE "status" = \'approved\' ORDER BY "created_at" DESC LIMIT ' + limit
  ).all();
  c.header("Cache-Control", "public, max-age=60");
  return c.json({
    reviews: (results || []).map((r) => ({
      id: r.id,
      name: r.name,
      townOrCompany: r.town_or_company,
      clientType: r.client_type,
      rating: r.rating,
      body: r.body,
      createdAt: r.created_at,
    })),
  });
});

// ---------- admin ----------

// Admin routes need "Authorization: Bearer <ADMIN_TOKEN>". ADMIN_TOKEN is a Cloudflare
// secret (wrangler secret put ADMIN_TOKEN). If it is not set, the routes stay closed.
adminReviewRoutes.use("*", async (c, next) => {
  const expected = c.env.ADMIN_TOKEN;
  if (!expected) return c.json({ error: "Admin access is not configured" }, 503);
  const header = c.req.header("Authorization") || "";
  const given = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!given || !(await tokenMatches(given, expected))) return c.json({ error: "Not allowed" }, 401);
  c.header("Cache-Control", "no-store");
  await next();
});

adminReviewRoutes.get("/", async (c) => {
  const status = c.req.query("status") || "pending";
  if (!["pending", "approved", "rejected", "all"].includes(status)) {
    return c.json({ error: "status must be pending, approved, rejected or all" }, 400);
  }
  const limit = Math.min(Math.max(Number(c.req.query("limit")) || 50, 1), 200);
  const where = status === "all" ? "" : 'WHERE "status" = ?';
  const stmt = c.env.DB.prepare(
    'SELECT "id","name","town_or_company","client_type","rating","body","email","status","reject_reason","created_at","moderated_at" FROM "reviews" ' +
    where + ' ORDER BY "created_at" ' + (status === "pending" ? "ASC" : "DESC") + ' LIMIT ' + limit
  );
  const { results } = await (status === "all" ? stmt : stmt.bind(status)).all();
  return c.json({
    reviews: (results || []).map((r) => ({
      id: r.id,
      name: r.name,
      townOrCompany: r.town_or_company,
      clientType: r.client_type,
      rating: r.rating,
      body: r.body,
      email: r.email,
      status: r.status,
      rejectReason: r.reject_reason,
      createdAt: r.created_at,
      moderatedAt: r.moderated_at,
    })),
  });
});

// Moderation changes the status only. The Founder & CEO can publish a pending review,
// hide a pending one, or take a published one down again.
async function moderate(c, newStatus, reason) {
  const id = c.req.param("id");
  const db = c.env.DB;
  const row = await db.prepare('SELECT "id","status" FROM "reviews" WHERE "id" = ?').bind(id).first();
  if (!row) return c.json({ error: "Review not found" }, 404);
  if (row.status === newStatus) return c.json({ error: "Review is already " + row.status }, 409);
  await db.prepare(
    'UPDATE "reviews" SET "status" = ?, "reject_reason" = ?, "moderated_at" = strftime(\'%Y-%m-%dT%H:%M:%SZ\', \'now\') WHERE "id" = ?'
  ).bind(newStatus, newStatus === "rejected" ? reason : null, id).run();
  console.log("[reviews] " + newStatus + " id=" + id);
  return c.json({ ok: true, id, status: newStatus });
}

adminReviewRoutes.post("/:id/approve", (c) => moderate(c, "approved", null));
adminReviewRoutes.post("/:id/reject", async (c) => {
  let reason = null;
  try {
    const raw = await c.req.json();
    reason = str(raw && raw.reason, 300);
  } catch {
    /* no body: the reason is optional */
  }
  return moderate(c, "rejected", reason);
});
