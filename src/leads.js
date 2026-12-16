// Lead intake.
//   POST /api/leads                              public, from the website form
//   GET  /api/admin/lead-drafts                  admin: list reply drafts (default: pending_approval)
//   POST /api/admin/lead-drafts/:id/approve      admin: mark a draft approved
//   POST /api/admin/lead-drafts/:id/reject       admin: mark a draft rejected
//
// Uses the D1 binding directly (env.DB). Tables are in migrations/0001_create_leads.sql.
// Nothing is emailed to the customer from here: approving a draft only marks it approved.
// Never log names, emails, phones or message text; log ids only.

import { Hono } from "hono";
import { classifyArea, estimate, buildDraft, lintDraft, SERVICES, ADDONS } from "./leadLogic.js";

export const publicLeadRoutes = new Hono();
export const adminLeadRoutes = new Hono();

const MAX_BODY_BYTES = 20000;
const MAX_PER_EMAIL_PER_HOUR = 3;
const MAX_PER_HOUR_TOTAL = 200;
const FREQUENCIES = ["once", "weekly", "biweekly", "monthly"];

// ---------- helpers ----------

function str(v, max) {
  if (v == null) return null;
  const s = String(v).replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  return s ? s.slice(0, max) : null;
}

function int(v, min, max) {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? Math.round(n) : NaN;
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

// ---------- POST /api/leads ----------

publicLeadRoutes.post("/", async (c) => {
  // CORS already limits browsers to the website origins. Also reject a request that
  // names some other origin, so a stray page cannot post leads from a browser.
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
  if (raw.website || raw.hp) {
    return c.json({ ok: true, id: crypto.randomUUID(), areaStatus: "unknown" }, 201);
  }

  const errors = {};
  const name = str(raw.name, 100);
  const email = str(raw.email, 254);
  const phoneRaw = str(raw.phone, 30);
  const phoneDigits = phoneRaw ? phoneRaw.replace(/\D/g, "") : "";
  if (!name) errors.name = "Please enter your name";
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) errors.email = "Please enter a valid email address";
  if (phoneRaw && (phoneDigits.length < 10 || phoneDigits.length > 15)) errors.phone = "Please enter a valid phone number";

  const zip = str(raw.zip, 12);
  const bedrooms = int(raw.bedrooms, 0, 50);
  const bathrooms = raw.bathrooms == null || raw.bathrooms === "" ? null : Number(raw.bathrooms);
  const sqft = int(raw.sqft, 1, 1000000);
  if (Number.isNaN(bedrooms)) errors.bedrooms = "Bedrooms must be a number";
  if (bathrooms != null && !(Number.isFinite(bathrooms) && bathrooms >= 0 && bathrooms <= 50)) errors.bathrooms = "Bathrooms must be a number";
  if (Number.isNaN(sqft)) errors.sqft = "Square feet must be a number";

  const service = str(raw.service, 20);
  if (service && !SERVICES[service]) errors.service = "Service must be one of " + Object.keys(SERVICES).join(", ");
  const frequency = str(raw.frequency, 20);
  if (frequency && !FREQUENCIES.includes(frequency)) errors.frequency = "Frequency must be one of " + FREQUENCIES.join(", ");
  const addons = Array.isArray(raw.addons) ? [...new Set(raw.addons.map((a) => str(a, 30)).filter(Boolean))].slice(0, 20) : [];
  if (raw.addons != null && !Array.isArray(raw.addons)) errors.addons = "Add-ons must be a list";

  if (Object.keys(errors).length) return c.json({ error: "Please check the highlighted fields", fields: errors }, 400);

  const message = str(raw.message, 2000);
  const town = str(raw.town, 80);
  const state = str(raw.state, 40);
  const source = (str(raw.source, 40) || "website").replace(/[^a-zA-Z0-9_.:-]/g, "") || "website";
  const luxury = raw.luxury === true || raw.luxury === "true";

  const db = c.env.DB;

  // Basic rate limiting from stored leads (no IP addresses are kept): at most a few
  // leads per email per hour and a global hourly cap. Add a Cloudflare rate-limiting
  // rule on this path for stronger protection.
  const since = new Date(Date.now() - 3600 * 1000).toISOString().replace(/\.\d+Z$/, "Z");
  const perEmail = await db.prepare('SELECT COUNT(*) AS n FROM "leads" WHERE "email" = ? AND "created_at" >= ?').bind(email.toLowerCase(), since).first();
  const total = await db.prepare('SELECT COUNT(*) AS n FROM "leads" WHERE "created_at" >= ?').bind(since).first();
  if ((perEmail?.n || 0) >= MAX_PER_EMAIL_PER_HOUR || (total?.n || 0) >= MAX_PER_HOUR_TOTAL) {
    return c.json({ error: "We already have your request. Please call or text us, or try again in a little while." }, 429);
  }

  const areaStatus = classifyArea({ zip, town, state });
  const est = estimate({ service, bedrooms, sqft, addons, luxury, message });
  const id = crypto.randomUUID();
  const draftId = crypto.randomUUID();
  const draft = buildDraft({
    lead: { name, service, bedrooms, sqft, areaStatus },
    est,
    env: c.env,
  });
  const lint = lintDraft(draft.body);
  const reasons = [...est.reasons];
  if (lint.length) reasons.push("Draft needs a wording check");

  try {
    await db.batch([
      db.prepare(
        'INSERT INTO "leads" ("id","name","email","phone","town","zip","state","service","bedrooms","bathrooms","sqft","addons","frequency","message","source","area_status","estimated_value","needs_owner_approval","approval_reasons") VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
      ).bind(id, name, email.toLowerCase(), phoneRaw, town, zip, state, service, bedrooms, bathrooms, sqft,
        addons.length ? addons.join(",") : null, frequency, message, source, areaStatus, est.total,
        est.needsOwnerApproval || lint.length ? 1 : 0, reasons.length ? reasons.join("; ") : null),
      db.prepare('INSERT INTO "lead_reply_drafts" ("id","lead_id","subject","body") VALUES (?,?,?,?)').bind(draftId, id, draft.subject, draft.body),
    ]);
  } catch (err) {
    console.error("[leads] store failed id=" + id + " " + (err && err.name));
    return c.json({ error: "We could not save your request. Please call or text us." }, 500);
  }

  console.log("[leads] created id=" + id + " area=" + areaStatus + " draft=" + draftId);
  const greeting = { core: "Great news, we serve your area!", colorado: "We're growing near you!", outside: "Coming soon to your area!" }[areaStatus] || null;
  return c.json({ ok: true, id, areaStatus, message: greeting, needsOwnerApproval: est.needsOwnerApproval }, 201);
});

// ---------- admin ----------

// Admin routes need "Authorization: Bearer <ADMIN_TOKEN>". ADMIN_TOKEN is a Cloudflare
// secret (wrangler secret put ADMIN_TOKEN). If it is not set, the routes stay closed.
adminLeadRoutes.use("*", async (c, next) => {
  const expected = c.env.ADMIN_TOKEN;
  if (!expected) return c.json({ error: "Admin access is not configured" }, 503);
  const header = c.req.header("Authorization") || "";
  const given = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!given || !(await tokenMatches(given, expected))) return c.json({ error: "Not allowed" }, 401);
  await next();
});

adminLeadRoutes.get("/", async (c) => {
  const status = c.req.query("status") || "pending_approval";
  if (!["pending_approval", "approved", "rejected", "all"].includes(status)) {
    return c.json({ error: "status must be pending_approval, approved, rejected or all" }, 400);
  }
  const limit = Math.min(Math.max(Number(c.req.query("limit")) || 50, 1), 200);
  const where = status === "all" ? "" : 'WHERE d."status" = ?';
  const stmt = c.env.DB.prepare(
    'SELECT d."id", d."lead_id", d."subject", d."body", d."status", d."created_at", d."approved_at", d."rejected_at", ' +
    'l."name", l."email", l."phone", l."area_status", l."service", l."estimated_value", l."needs_owner_approval", l."approval_reasons" ' +
    'FROM "lead_reply_drafts" d JOIN "leads" l ON l."id" = d."lead_id" ' + where + ' ORDER BY d."created_at" ASC LIMIT ' + limit
  );
  const { results } = await (status === "all" ? stmt : stmt.bind(status)).all();
  return c.json({ drafts: results || [] });
});

async function review(c, newStatus, column) {
  const id = c.req.param("id");
  const db = c.env.DB;
  const draft = await db.prepare('SELECT "id","status" FROM "lead_reply_drafts" WHERE "id" = ?').bind(id).first();
  if (!draft) return c.json({ error: "Draft not found" }, 404);
  if (draft.status !== "pending_approval") return c.json({ error: "Draft is already " + draft.status }, 409);
  const res = await db.prepare(
    'UPDATE "lead_reply_drafts" SET "status" = ?, "' + column + '" = strftime(\'%Y-%m-%dT%H:%M:%SZ\', \'now\') WHERE "id" = ? AND "status" = \'pending_approval\''
  ).bind(newStatus, id).run();
  if ((res.meta?.changes ?? 1) === 0) return c.json({ error: "Draft was already reviewed" }, 409);

  // TODO(email): sending is intentionally NOT wired up. When the Founder & CEO turns on
  // email sending (src/email.js sendEmail; Cloudflare Email Sending is planned), send the
  // approved draft from here and then move the lead to 'contacted' (or 'estimate_sent'
  // when the draft contains an estimate).
  console.log("[leads] draft " + newStatus + " id=" + id);
  return c.json({ ok: true, id, status: newStatus });
}

adminLeadRoutes.post("/:id/approve", (c) => review(c, "approved", "approved_at"));
adminLeadRoutes.post("/:id/reject", (c) => review(c, "rejected", "rejected_at"));
