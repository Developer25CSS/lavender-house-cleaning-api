// Client reviews (owner turned this on Dec 23, 2026).
//   GET/POST /api/client-reviews, owner: /api/staff/client-reviews
// Fair rule (FTC 16 CFR 465): every real review is published, good or bad. A review can be left
// out only for one of the reasons below, never for its stars or tone. Nobody can edit the words.
// Cleaner ratings tied to a customer account stay in src/reviews.js.
import { Hono } from "hono";
import { requireAuth, requireRole, requireActiveStaff } from "./middleware.js";
import { rateLimit, isEmail, okStr, cleanStr } from "./security.js";
import { contactProblem } from "./contact-check.js";
import { sendEmail, sendLater, reviewAlert } from "./email.js";

export const REASONS = {
  not_client: "Not from a client of ours", private_info: "Shows private information", abusive: "Threats, hate or abuse",
  spam: "Advertising or spam", off_topic: "Not about our service", asked: "The writer asked us to remove it",
};
let ready = null;
export const reviewTable = (env) => (ready = ready || env.DB.batch([
  env.DB.prepare(`CREATE TABLE IF NOT EXISTS "ClientReview" ("id" TEXT NOT NULL PRIMARY KEY, "name" TEXT NOT NULL, "town" TEXT, "rating" INTEGER NOT NULL CHECK ("rating" BETWEEN 1 AND 5), "body" TEXT NOT NULL, "email" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'pending', "reason" TEXT, "createdAt" TEXT NOT NULL, "decidedAt" TEXT)`),
  env.DB.prepare(`CREATE TRIGGER IF NOT EXISTS "ClientReview_words_fixed" BEFORE UPDATE OF "name","town","rating","body","email","createdAt" ON "ClientReview" BEGIN SELECT RAISE(ABORT, 'review text cannot be edited'); END`),
]).catch((e) => { ready = null; throw e; }));
const all = async (env, sql, ...a) => (await env.DB.prepare(sql).bind(...a).all()).results;

export const pub = new Hono();
pub.get("/", async (c) => {
  await reviewTable(c.env);
  c.header("Cache-Control", "public, max-age=60");
  return c.json(await all(c.env, `SELECT id, name, town, rating, body, createdAt FROM "ClientReview" WHERE status = 'published' ORDER BY createdAt DESC LIMIT 100`));
});
pub.post("/", rateLimit({ windowMs: 15 * 60 * 1000, max: 5 }), async (c) => {
  const b = await c.req.json();
  if (b.website) return c.json({ ok: true }, 201);
  const rating = Number(b.rating);
  if (!okStr(b.name, 80, true) || !okStr(b.town, 80) || !isEmail(b.email) || !Number.isInteger(rating) || rating < 1 || rating > 5 || !okStr(b.body, 1500, true) || b.body.trim().length < 10) return c.json({ error: "Please add your name, email, stars and a few words" }, 400);
  if (b.agree !== true) return c.json({ error: "Please confirm this is your own experience and we may publish it" }, 400);
  const bad = await contactProblem(c.env, { email: b.email }, { phoneRequired: false });
  if (bad) return c.json(bad, 422);
  await reviewTable(c.env);
  const email = b.email.trim().toLowerCase(), day = new Date(Date.now() - 864e5).toISOString();
  const [n] = await all(c.env, `SELECT COUNT(*) AS total, SUM(email = ?) AS mine FROM "ClientReview" WHERE createdAt > ?`, email, day);
  if ((n.mine || 0) >= 2 || n.total >= 200) return c.json({ error: "We already have your review. Thank you!" }, 429);
  const r = { id: crypto.randomUUID(), name: cleanStr(b.name), town: cleanStr(b.town), rating, body: cleanStr(b.body), email };
  await c.env.DB.prepare(`INSERT INTO "ClientReview" (id, name, town, rating, body, email, createdAt) VALUES (?,?,?,?,?,?,?)`).bind(r.id, r.name, r.town, rating, r.body, email, new Date().toISOString()).run();
  sendLater(c, sendEmail(c.env, reviewAlert(c.env, r)));
  return c.json({ ok: true }, 201);
});

export const staff = new Hono();
staff.use("*", requireAuth, requireRole("ADMIN"), requireActiveStaff);
staff.get("/", async (c) => {
  await reviewTable(c.env);
  return c.json({ reasons: REASONS, reviews: await all(c.env, `SELECT r.*, (SELECT COUNT(*) FROM "Booking" b WHERE b.email = r.email AND b.status = 'COMPLETED') AS visits FROM "ClientReview" r ORDER BY (r.status = 'pending') DESC, r.createdAt DESC LIMIT 300`) });
});
staff.post("/:id/:what{publish|leave-out}", async (c) => {
  await reviewTable(c.env);
  const { id, what } = c.req.param(), { reason } = await c.req.json();
  if (what === "leave-out" && !Object.hasOwn(REASONS, String(reason))) return c.json({ error: "Choose one of the listed reasons" }, 400);
  const r = await c.env.DB.prepare(`UPDATE "ClientReview" SET status = ?, reason = ?, decidedAt = ? WHERE id = ?`).bind(what === "publish" ? "published" : "left_out", what === "publish" ? null : reason, new Date().toISOString(), id).run();
  return r.meta.changes ? c.json({ ok: true }) : c.json({ error: "Review not found" }, 404);
});
