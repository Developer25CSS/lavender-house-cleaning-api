// Leads (owner turned this on Dec 23, 2026).
//   POST /api/questions                 public: "Ask a Question" form
//   GET  /api/staff/leads               owner: new booking requests and questions, each with a reply ready to edit
//   POST /api/staff/leads/:kind/:id/send   owner: sends the reply she approved, from info@
//   POST /api/staff/leads/question/:id/close
//   GET  /api/brief                     Grok's morning brief: counts only, needs the BRIEF_KEY secret
// Nothing is ever sent to a client until the owner presses Send. Prices come from the request
// itself (worked out on the website from features-config.js), so there is no second price list here.
import { Hono } from "hono";
import { requireAuth, requireRole, requireActiveStaff } from "./middleware.js";
import { rateLimit, isEmail, okStr, cleanStr } from "./security.js";
import { contactProblem } from "./contact-check.js";
import { sendEmail, sendLater, questionReceived, questionAlert, ownerReply, replyDraft } from "./email.js";
import { tables as safetyTables } from "./safety.js";
import { reviewTable } from "./client-reviews.js";

const now = () => new Date().toISOString();
const TABLES = [
  `CREATE TABLE IF NOT EXISTS "ClientQuestion" ("id" TEXT NOT NULL PRIMARY KEY, "name" TEXT NOT NULL, "email" TEXT NOT NULL, "phone" TEXT, "zip" TEXT, "message" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'new', "createdAt" TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS "LeadReply" ("id" TEXT NOT NULL PRIMARY KEY, "kind" TEXT NOT NULL, "refId" TEXT NOT NULL, "subject" TEXT NOT NULL, "body" TEXT NOT NULL, "sentAt" TEXT NOT NULL, "sentBy" TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS "LeadReply_ref_idx" ON "LeadReply"("kind", "refId")`,
];
let ready = null;
const tables = (env) => (ready = ready || env.DB.batch(TABLES.map((t) => env.DB.prepare(t))).catch((e) => { ready = null; throw e; }));
const one = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).first();
const run = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).run();
const all = async (env, sql, ...a) => (await env.DB.prepare(sql).bind(...a).all()).results;

export const questions = new Hono();
questions.post("/", rateLimit({ windowMs: 15 * 60 * 1000, max: 5 }), async (c) => {
  const b = await c.req.json();
  if (b.website) return c.json({ ok: true }, 201); // hidden field only bots fill in
  if (!okStr(b.name, 100, true) || !isEmail(b.email) || !okStr(b.phone, 30) || !okStr(b.message, 2000, true) || (b.zip && !/^\d{5}$/.test(b.zip))) {
    return c.json({ error: "Please check your name, email, ZIP code and question" }, 400);
  }
  const bad = await contactProblem(c.env, b, { phoneRequired: false });
  if (bad) return c.json(bad, 422);
  await tables(c.env);
  const email = b.email.trim().toLowerCase(), hour = new Date(Date.now() - 36e5).toISOString();
  const n = await one(c.env, `SELECT COUNT(*) AS total, SUM(email = ?) AS mine FROM "ClientQuestion" WHERE createdAt > ?`, email, hour);
  if ((n.mine || 0) >= 3 || n.total >= 100) return c.json({ error: "We have your question. For a faster answer, call or text us." }, 429);
  const q = { id: crypto.randomUUID(), name: cleanStr(b.name), email, phone: cleanStr(b.phone), zip: b.zip || null, message: cleanStr(b.message), createdAt: now() };
  await run(c.env, `INSERT INTO "ClientQuestion" (id, name, email, phone, zip, message, createdAt) VALUES (?,?,?,?,?,?,?)`, q.id, q.name, q.email, q.phone, q.zip, q.message, q.createdAt);
  sendLater(c, Promise.all([sendEmail(c.env, questionReceived(c.env, q)), sendEmail(c.env, questionAlert(c.env, q))]));
  return c.json({ ok: true }, 201);
});

export const staff = new Hono();
staff.use("*", requireAuth, requireRole("ADMIN"), requireActiveStaff);
staff.get("/", async (c) => {
  await tables(c.env); await safetyTables(c.env);
  const replies = Object.fromEntries((await all(c.env, `SELECT kind, refId, MAX(sentAt) AS sentAt FROM "LeadReply" GROUP BY kind, refId`)).map((r) => [r.kind + r.refId, r.sentAt]));
  const bookings = await all(c.env, `SELECT b.id, b.name, b.email, b.phone, b.service, b.homeSize, b.area, b.addons, b.totalPrice, b.createdAt, s.idStatus FROM "Booking" b LEFT JOIN "VisitSafety" s ON s.bookingId = b.id WHERE b.status = 'PENDING' ORDER BY b.createdAt DESC LIMIT 200`);
  const asked = await all(c.env, `SELECT * FROM "ClientQuestion" WHERE status = 'new' ORDER BY createdAt DESC LIMIT 200`);
  return c.json([...asked.map((q) => ({ ...q, kind: "question" })), ...bookings.map((b) => ({ ...b, kind: "booking" }))]
    .map((l) => ({ ...l, repliedAt: replies[l.kind + l.id] || null, draft: replyDraft(c.env, l) })));
});
const find = (c, kind, id) => kind === "booking" ? one(c.env, `SELECT id, name, email FROM "Booking" WHERE id = ?`, id) : kind === "question" ? one(c.env, `SELECT id, name, email FROM "ClientQuestion" WHERE id = ?`, id) : null;
staff.post("/:kind/:id/send", async (c) => {
  await tables(c.env);
  const { kind, id } = c.req.param(), { subject, body } = await c.req.json();
  if (!okStr(subject, 150, true) || !okStr(body, 5000, true)) return c.json({ error: "Write a subject and a message first" }, 400);
  if (/\[[^\]]*\]/.test(subject + body)) return c.json({ error: "Fill in the part in [brackets] first" }, 400);
  const to = await find(c, kind, id);
  if (!to) return c.json({ error: "Request not found" }, 404);
  const mail = await sendEmail(c.env, ownerReply(c.env, to, subject.trim(), body.trim()));
  if (!mail.sent) return c.json({ error: "The email could not be sent. Check the Emails tab, then try again." }, 502);
  await run(c.env, `INSERT INTO "LeadReply" (id, kind, refId, subject, body, sentAt, sentBy) VALUES (?,?,?,?,?,?,?)`, crypto.randomUUID(), kind, id, subject.trim(), body.trim(), now(), c.get("user").id);
  if (kind === "question") await run(c.env, `UPDATE "ClientQuestion" SET status = 'answered' WHERE id = ?`, id);
  return c.json({ ok: true });
});
staff.post("/question/:id/close", async (c) => { await tables(c.env); await run(c.env, `UPDATE "ClientQuestion" SET status = 'closed' WHERE id = ?`, c.req.param("id")); return c.json({ ok: true }); });

// Counts only: no names, contact details, addresses, codes or message text.
const hash = async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
export const brief = new Hono();
brief.get("/", rateLimit({ windowMs: 15 * 60 * 1000, max: 30 }), async (c) => {
  c.header("Cache-Control", "no-store");
  const key = c.env.BRIEF_KEY || "", given = (c.req.header("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (key.length < 24) return c.json({ error: "The brief is not turned on yet" }, 503);
  const [a, b] = await Promise.all([hash(key), hash(given)]);
  if (a.reduce((d, x, i) => d | (x ^ b[i]), 0)) return c.json({ error: "Not allowed" }, 401);
  await Promise.all([tables(c.env), safetyTables(c.env), reviewTable(c.env)]);
  const day = Date.now() - 864e5, iso = new Date(day).toISOString();
  const n = async (sql, ...v) => (await one(c.env, `SELECT COUNT(*) AS n FROM ${sql}`, ...v)).n;
  const recent = (await all(c.env, `SELECT createdAt FROM "Booking" ORDER BY rowid DESC LIMIT 500`)).filter((r) => new Date(r.createdAt).getTime() > day).length;
  const open = `"Booking" b LEFT JOIN "VisitSafety" s ON s.bookingId = b.id WHERE b.status = `;
  return c.json({
    asOf: now(),
    bookingRequestsLast24h: recent,
    questionsLast24h: await n(`"ClientQuestion" WHERE createdAt > ?`, iso),
    waitingForOwner: {
      questionsToAnswer: await n(`"ClientQuestion" WHERE status = 'new'`),
      visitsReadyToApprove: await n(open + `'PENDING' AND s.idStatus IN ('verified','in_person')`),
      idNamesToCompare: await n(open + `'PENDING' AND s.idStatus = 'review'`),
      personalIdChecksAsked: await n(open + `'PENDING' AND s.idStatus = 'asked'`),
      applicantsToReview: await n(`"Applicant" WHERE status = 'PENDING' AND quizPassed = 1`),
      reviewsToRead: await n(`"ClientReview" WHERE status = 'pending'`),
    },
    clientsStillToVerifyId: await n(open + `'PENDING' AND COALESCE(s.idStatus,'none') IN ('none','started','processing','retry')`),
    approvedVisitsOpen: await n(open + `'CONFIRMED' AND s.checkOutAt IS NULL`),
    cleanersInHomesNow: await n(open + `'CONFIRMED' AND s.checkInAt IS NOT NULL AND s.checkOutAt IS NULL`),
    openHelpAlerts: await n(`"VisitSafety" WHERE helpAt IS NOT NULL AND helpDoneAt IS NULL`),
  });
});
