// Room photos and client sign-off (owner's rule, Dec 28, 2026).
//
// Cleaner: a before photo of each room at arrival, an after photo when it is done, then "Send".
// Client:  gets an email with a private link and taps Approve or asks for a fix, one time,
//          while the cleaner is still there. The cleaner can check out once the client approves.
// No answer: one reminder at 8 minutes. At 15 minutes the photos become the record and the
//          cleaner is free to go. After a fix the client has 5 more minutes. Nobody comes back.
//          The clock starts only if the email really went out.
// Every after photo is looked at by src/photo-check.js. That is a hint for the cleaner, never a gate.
// Photos arrive as JPEGs redrawn in the browser, so they carry no location data.
import { Hono } from "hono";
import { rateLimit } from "./security.js";
import { sha256, newToken } from "./identity.js";
import { SAFETY_TABLES } from "./safety-schema.js";
import { checkPhoto, shotList, levelName } from "./photo-check.js";
import { sendEmail, sendLater, photosReady, photoAlert } from "./email.js";

const WAIT_MIN = 15, REMIND_MIN = 8, AGAIN_MIN = 5, LINK_DAYS = 30, KEEP_DAYS = 180;
const MAX_CHARS = 560000, MAX_PHOTOS = 80, MAX_PER_SET = 6;
export const PHOTO_BODY_LIMIT = 600 * 1024;
export const MAY_LEAVE = ["approved", "no_answer", "open_issue", "released"];

const now = () => new Date().toISOString();
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const MIN = 6e4, DAY = 864e5;
const one = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).first();
const run = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).run();
const all = async (env, sql, ...a) => (await env.DB.prepare(sql).bind(...a).all()).results;
let ready = null;
function tables(env) {
  if (!ready) ready = env.DB.batch(SAFETY_TABLES.map((s) => env.DB.prepare(s))).catch((e) => { ready = null; throw e; });
  return ready;
}

const getRow = (env, id) => one(env, `SELECT * FROM "VisitReview" WHERE bookingId = ?`, id);
async function ensure(env, id) {
  await run(env, `INSERT OR IGNORE INTO "VisitReview" (bookingId, state, seed, createdAt) VALUES (?, 'open', ?, ?)`, id, newToken(), now());
  return getRow(env, id);
}
// The same private link every time, worked out from a saved random seed. The link itself is never stored.
async function linkToken(env, r) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.JWT_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const s = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`signoff:${r.bookingId}:${r.seed}`)));
  return btoa(String.fromCharCode(...s)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const visit = (env, id) => one(env, `SELECT b.id, b.name, b.email, b.phone, b.area, b.service, b.homeSize, b.addons, u.name AS cleaner FROM "Booking" b LEFT JOIN "User" u ON u.id = b.assignedCleanerId WHERE b.id = ?`, id);

const waitFor = (r) => (r.fixes > 0 ? AGAIN_MIN : WAIT_MIN);

// Moves the clock on: one reminder, then free to go. Safe to call from anywhere, any number of times.
async function settle(env, r) {
  if (!r || r.state !== "sent") return r;
  const age = Date.now() - new Date(r.sentAt).getTime(), wait = waitFor(r);
  if (age >= wait * MIN) {
    const done = await run(env, `UPDATE "VisitReview" SET state = 'no_answer', closedAt = ? WHERE bookingId = ? AND state = 'sent' AND sentAt = ?`, now(), r.bookingId, r.sentAt);
    if (done.meta.changes) await sendEmail(env, photoAlert(env, await visit(env, r.bookingId), "no_answer"));
  } else if (!r.fixes && age >= REMIND_MIN * MIN && !r.remindedAt) {
    const mine = await run(env, `UPDATE "VisitReview" SET remindedAt = ? WHERE bookingId = ? AND state = 'sent' AND remindedAt IS NULL`, now(), r.bookingId);
    if (mine.meta.changes) await sendEmail(env, photosReady(env, await visit(env, r.bookingId), await linkToken(env, r), { reminder: true, minutes: Math.max(1, Math.floor(wait - age / MIN)) }));
  }
  return getRow(env, r.bookingId);
}
export async function mayLeave(env, id) {
  await tables(env);
  const r = await settle(env, await getRow(env, id));
  return !!r && MAY_LEAVE.includes(r.state);
}
export async function reviewStates(env) {
  await tables(env);
  return Object.fromEntries((await all(env, `SELECT bookingId, state, note, sentAt, closedAt FROM "VisitReview"`)).map((r) => [r.bookingId, { state: r.state, note: r.note, sentAt: r.sentAt, closedAt: r.closedAt }]));
}
const list = (env, id) => all(env, `SELECT id, room, kind, takenAt, checkOk, checkNote FROM "VisitPhoto" WHERE bookingId = ? ORDER BY takenAt`, id);
const minutesLeft = (r) => r.state === "sent" ? Math.max(0, Math.ceil(waitFor(r) - (Date.now() - new Date(r.sentAt).getTime()) / MIN)) : null;
const summary = (r, photos) => ({ state: r ? r.state : "open", note: r ? r.note : null, fixes: r ? r.fixes : 0, fixAt: r ? r.fixAt : null, sentAt: r ? r.sentAt : null, closedAt: r ? r.closedAt : null, minutesLeft: r ? minutesLeft(r) : null, photos });
// A JPEG in base64 always starts with /9j/.
const goodJpeg = (d) => typeof d === "string" && d.length <= MAX_CHARS && d.startsWith("/9j/") && /^[A-Za-z0-9+/]+={0,2}$/.test(d);
async function onePhoto(c, id) {
  const p = await one(c.env, `SELECT data FROM "VisitPhoto" WHERE id = ? AND bookingId = ?`, c.req.param("pid"), id);
  return p ? c.json({ data: p.data }) : c.json({ error: "Photo not found" }, 404);
}
async function sendToClient(env, id) {
  const r = await getRow(env, id), token = await linkToken(env, r), b = await visit(env, id);
  await run(env, `UPDATE "VisitReview" SET tokenHash = ?, tokenExpires = ? WHERE bookingId = ?`, await sha256(token), new Date(Date.now() + LINK_DAYS * DAY).toISOString(), id);
  const mail = await sendEmail(env, photosReady(env, b, token, { minutes: waitFor(r), second: r.fixes > 0 }));
  await run(env, `UPDATE "VisitReview" SET state = ?, sentAt = ?, remindedAt = NULL WHERE bookingId = ?`, mail.sent ? "sent" : "not_sent", now(), id);
  return mail.sent;
}

// ---------- Cleaner (mounted in safety.js after its "is this my visit" check; s = that visit) ----------
export function crewPhotoRoutes(crew) {
  crew.get("/:id/photos", async (c) => {
    const id = c.get("s").bookingId, r = await settle(c.env, await getRow(c.env, id));
    const photos = await list(c.env, id), service = c.get("s").service;
    // What to show in each room for the cleaning this client bought.
    return c.json({ ...summary(r, photos), level: levelName(service), shots: Object.fromEntries([...new Set(photos.map((p) => p.room))].map((x) => [x, shotList(service, x)])) });
  });
  crew.get("/:id/photos/:pid", (c) => onePhoto(c, c.get("s").bookingId));
  crew.post("/:id/photos", async (c) => {
    const s = c.get("s"), id = s.bookingId, body = await c.req.json(), kind = body.kind, data = body.data;
    const room = String(body.room || "").replace(/\s+/g, " ").trim();
    if (!s.checkInAt) return c.json({ error: "Check in first" }, 409);
    if (s.checkOutAt) return c.json({ error: "This visit is finished" }, 409);
    if (!["before", "after"].includes(kind) || !room || room.length > 40 || !/^[\p{L}\p{N} .,'&()#-]+$/u.test(room)) return c.json({ error: "Choose a room" }, 400);
    if (!goodJpeg(data)) return c.json({ error: "That photo could not be read. Please take it again." }, 400);
    const r = await ensure(c.env, id), photos = await list(c.env, id), here = photos.filter((p) => p.room === room);
    if (!["open", "fix"].includes(r.state)) return c.json({ error: "The photos were already sent to the client" }, 409);
    const has = (k) => here.some((p) => p.kind === k);
    if (kind === "before" && (r.state === "fix" || has("after"))) return c.json({ error: "Before photos are locked once a room has an after photo" }, 409);
    if (kind === "after" && !has("before")) return c.json({ error: "Take the before photo of this room first" }, 409);
    const fresh = here.filter((p) => p.kind === kind && (r.state !== "fix" || p.takenAt > r.fixAt));
    if (fresh.length >= MAX_PER_SET || photos.length >= MAX_PHOTOS) return c.json({ error: "That is enough photos for this room" }, 409);
    const pid = crypto.randomUUID(), at = now();
    const look = kind === "after" ? await checkPhoto(c.env, { service: s.service, room, data }) : { ok: null, note: null };
    await run(c.env, `INSERT INTO "VisitPhoto" (id, bookingId, room, kind, data, takenAt, takenBy, checkOk, checkNote) VALUES (?,?,?,?,?,?,?,?,?)`, pid, id, room, kind, data, at, c.get("user").id, look.ok == null ? null : look.ok ? 1 : 0, look.note);
    return c.json({ id: pid, room, kind, takenAt: at, checkOk: look.ok, checkNote: look.note }, 201);
  });
  crew.post("/:id/photos/:pid/remove", async (c) => {
    const id = c.get("s").bookingId, r = await getRow(c.env, id);
    if (!r || !["open", "fix"].includes(r.state)) return c.json({ error: "The photos were already sent to the client" }, 409);
    // During a fix, only the new photos can be retaken. What the client already saw stays.
    await run(c.env, `DELETE FROM "VisitPhoto" WHERE id = ? AND bookingId = ? AND takenAt > ?`, c.req.param("pid"), id, r.state === "fix" ? r.fixAt : "");
    return c.json({ ok: true });
  });
  crew.post("/:id/send-photos", async (c) => {
    const id = c.get("s").bookingId, r = await getRow(c.env, id), photos = await list(c.env, id);
    if (!r || !photos.length) return c.json({ error: "Add photos of each room first" }, 409);
    if (!["open", "fix", "not_sent"].includes(r.state)) return c.json({ error: "The photos were already sent to the client" }, 409);
    const missing = [...new Set(photos.map((p) => p.room))].filter((x) => !photos.some((p) => p.room === x && p.kind === "after"));
    if (missing.length) return c.json({ error: `Take an after photo of: ${missing.join(", ")}` }, 409);
    if (r.state === "fix" && !photos.some((p) => p.kind === "after" && p.takenAt > r.fixAt)) return c.json({ error: "Take a new after photo of what you fixed" }, 409);
    // Claim it first, so a double tap can't send two emails.
    const mine = await run(c.env, `UPDATE "VisitReview" SET state = 'sending' WHERE bookingId = ? AND state = ?`, id, r.state);
    if (!mine.meta.changes) return c.json({ error: "Already sending" }, 409);
    try { return c.json({ sent: await sendToClient(c.env, id) }); }
    catch (e) { await run(c.env, `UPDATE "VisitReview" SET state = ? WHERE bookingId = ? AND state = 'sending'`, r.state, id); throw e; }
  });
}

// The owner tries the photo checker with any photo. Nothing is saved.
export async function photoTest(c) {
  const { data, service, room } = await c.req.json();
  if (!goodJpeg(data)) return c.json({ error: "That photo could not be read" }, 400);
  return c.json({ on: !!c.env.AI, ...(await checkPhoto(c.env, { service: String(service || ""), room: String(room || "Kitchen").slice(0, 40), data })) });
}

// ---------- Owner (mounted in safety.js after its booking check; b = that booking) ----------
export function ownerPhotoRoutes(owner) {
  owner.get("/:id/photos", async (c) => { const id = c.get("b").id; return c.json(summary(await settle(c.env, await getRow(c.env, id)), await list(c.env, id))); });
  owner.get("/:id/photos/:pid", (c) => onePhoto(c, c.get("b").id));
  // Lets the cleaner go without the client's answer.
  owner.post("/:id/release", async (c) => {
    const id = c.get("b").id; await ensure(c.env, id);
    await run(c.env, `UPDATE "VisitReview" SET state = 'released', closedAt = ? WHERE bookingId = ? AND state NOT IN ('approved','no_answer','open_issue')`, now(), id);
    return c.json({ ok: true });
  });
  // When the email could not go out: a link the owner can text. The clock starts now.
  owner.post("/:id/photo-link", async (c) => {
    const id = c.get("b").id, r = await getRow(c.env, id);
    if (!r || !["sent", "not_sent"].includes(r.state)) return c.json({ error: "The cleaner has not sent the photos yet" }, 409);
    if (r.state === "not_sent") await run(c.env, `UPDATE "VisitReview" SET state = 'sent', sentAt = ? WHERE bookingId = ? AND state = 'not_sent'`, now(), id);
    return c.json({ link: `${(c.env.SITE_URL || "https://www.lavenderhousecleaning.company").replace(/\/$/, "")}/signoff#${await linkToken(c.env, r)}` });
  });
}

// ---------- Client's private page ----------
export const signoff = new Hono();
signoff.use("*", async (c, next) => { await next(); c.header("Cache-Control", "no-store"); });
signoff.use("*", rateLimit({ windowMs: 15 * 60 * 1000, max: 600 }), async (c, next) => {
  const t = c.req.header("X-Contract-Token") || "", bad = () => c.json({ error: "This link is invalid or has expired" }, 401);
  if (!/^[\w-]{40,60}$/.test(t)) return bad();
  await tables(c.env);
  const r = await settle(c.env, await one(c.env, `SELECT * FROM "VisitReview" WHERE tokenHash = ?`, await sha256(t)));
  if (!r || r.tokenExpires < now()) return bad();
  c.set("r", r);
  await next();
});
const first = (n) => String(n || "").trim().split(/\s+/)[0] || null;
signoff.get("/", async (c) => {
  const r = c.get("r"), b = await visit(c.env, r.bookingId);
  // The client sees every photo. The checker's hints stay between the cleaner and the office.
  const photos = (await list(c.env, r.bookingId)).map(({ id, room, kind, takenAt }) => ({ id, room, kind, takenAt }));
  return c.json({ ...summary(r, photos), level: levelName(b.service), shots: Object.fromEntries([...new Set(photos.map((p) => p.room))].map((x) => [x, shotList(b.service, x)])), name: first(b.name), cleaner: first(b.cleaner), service: b.service, homeSize: b.homeSize, addons: b.addons });
});
signoff.get("/photos/:pid", (c) => onePhoto(c, c.get("r").bookingId));
const LATE = "This visit is already closed. Call or text us and we'll help.";
signoff.post("/approve", async (c) => {
  const r = c.get("r");
  if (r.state === "approved") return c.json({ state: "approved" });
  const u = await run(c.env, `UPDATE "VisitReview" SET state = 'approved', closedAt = ? WHERE bookingId = ? AND state = 'sent'`, now(), r.bookingId);
  return u.meta.changes ? c.json({ state: "approved" }) : c.json({ error: LATE }, 409);
});
// First time: the cleaner fixes it now. After that the visit closes with a note for the owner.
signoff.post("/fix", async (c) => {
  const r = c.get("r"), note = String((await c.req.json()).note || "").trim();
  if (note.length < 3 || note.length > 600) return c.json({ error: "Please tell us what to fix, and in which room" }, 400);
  const again = r.fixes > 0, at = now();
  const u = again
    ? await run(c.env, `UPDATE "VisitReview" SET state = 'open_issue', note = ?, closedAt = ? WHERE bookingId = ? AND state = 'sent'`, note, at, r.bookingId)
    : await run(c.env, `UPDATE "VisitReview" SET state = 'fix', note = ?, fixes = 1, fixAt = ? WHERE bookingId = ? AND state = 'sent' AND fixes = 0`, note, at, r.bookingId);
  if (!u.meta.changes) return c.json({ error: LATE }, 409);
  if (again) sendLater(c, visit(c.env, r.bookingId).then((b) => sendEmail(c.env, photoAlert(c.env, b, "open_issue", note))));
  return c.json({ state: again ? "open_issue" : "fix" });
});

// ---------- Every 10 minutes ----------
export async function photoSweep(env) {
  await tables(env);
  for (const r of await all(env, `SELECT * FROM "VisitReview" WHERE state = 'sent' LIMIT 50`)) await settle(env, r);
  // A send that was cut off goes back to "not sent", so the cleaner can try again.
  await run(env, `UPDATE "VisitReview" SET state = 'not_sent' WHERE state = 'sending' AND bookingId IN (SELECT bookingId FROM "VisitPhoto" GROUP BY bookingId HAVING MAX(takenAt) < ?)`, ago(5 * MIN));
  await run(env, `DELETE FROM "VisitPhoto" WHERE takenAt < ?`, ago(KEEP_DAYS * DAY));
}
