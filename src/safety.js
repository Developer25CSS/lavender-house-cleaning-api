// "Nothing blind" (owner's rule, Dec 2026): a visit can't be approved until the
// client's ID is checked, and a cleaner can't start until the door codes match.
//
// Client: books -> checks ID with Stripe, or asks for an in-person check -> owner approves.
// Door:   the cleaner says the crew code, the client answers with the client code,
//         and the cleaner enters it to check in.
// ID photos, selfies and ID numbers never reach this system.
import { Hono } from "hono";
import { requireAuth, requireRole, requireActiveStaff } from "./middleware.js";
import { rateLimit } from "./security.js";
import { stripe, stripeProblem, identityStatus, sha256, newToken, namesMatch } from "./identity.js";
import { phoneLookupStatus } from "./contact-check.js";
import { SAFETY_TABLES } from "./safety-schema.js";
import { crewPhotoRoutes, ownerPhotoRoutes, photoTest, mayLeave, reviewStates } from "./visit-photos.js";
import { sendEmail, sendLater, idCheckAlert, idCheckLink, helpAlert, lateAlert } from "./email.js";

const LINK_DAYS = 14, ID_GOOD_DAYS = 365, ERASE_AFTER_DAYS = 90, MAX_CODE_TRIES = 5;
export const ID_OK = ["verified", "in_person"];

const now = () => new Date().toISOString();
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const DAY = 864e5;
const one = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).first();
const run = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).run();
const all = async (env, sql, ...a) => (await env.DB.prepare(sql).bind(...a).all()).results;

let ready = null;
export function tables(env) {
  if (!ready) ready = env.DB.batch(SAFETY_TABLES.map((s) => env.DB.prepare(s))).catch((e) => { ready = null; throw e; });
  return ready;
}
const code4 = () => { const n = new Uint32Array(1); do crypto.getRandomValues(n); while (n[0] >= 4294960000); return String(n[0] % 10000).padStart(4, "0"); };
const siteUrl = (c) => {
  const allowed = (c.env.CORS_ORIGIN || "").split(",").map((o) => o.trim()), origin = c.req.header("Origin");
  return allowed.includes(origin) ? origin : (c.env.SITE_URL || "https://www.lavenderhousecleaning.company").replace(/\/$/, "");
};

// ---------- Used by bookings.js ----------
// Every new booking gets a safety record and a private link. A logged-in client
// whose ID was checked in the last year does not have to repeat it.
export async function startSafety(env, booking) {
  await tables(env);
  const past = booking.userId ? await one(env,
    `SELECT idStatus, idName, idCheckedAt FROM "VisitSafety" WHERE userId = ? AND idStatus IN ('verified','in_person') AND idCheckedAt > ? ORDER BY idCheckedAt DESC LIMIT 1`,
    booking.userId, ago(ID_GOOD_DAYS * DAY)) : null;
  // The check only carries over to the same person.
  const keep = past && namesMatch(past.idName || "", booking.name) ? past : null;
  const token = newToken();
  await run(env, `INSERT INTO "VisitSafety" (bookingId, userId, tokenHash, tokenExpires, idStatus, idName, idCheckedAt, createdAt) VALUES (?,?,?,?,?,?,?,?)`,
    booking.id, booking.userId, await sha256(token), new Date(Date.now() + LINK_DAYS * DAY).toISOString(),
    keep ? keep.idStatus : "none", keep ? keep.idName : null, keep ? keep.idCheckedAt : null, now());
  return { token, idStatus: keep ? keep.idStatus : "none" };
}
export async function safetyFor(env, id) { await tables(env); return one(env, `SELECT * FROM "VisitSafety" WHERE bookingId = ?`, id); }

// A cleaner can be given visits only after the owner records their ID and background check.
export async function crewChecks(env) {
  await tables(env);
  return Object.fromEntries((await all(env, `SELECT userId, checkedAt FROM "CrewCheck"`)).map((r) => [r.userId, r.checkedAt]));
}

export async function contractorLogins(env) {
  await tables(env);
  return all(env, `SELECT l.userId, l.applicationId, l.firstHash, u.email, u.passwordHash, u.employmentStatus FROM "ContractorLogin" l JOIN "User" u ON u.id = l.userId`);
}

// Door codes are made when the owner approves the visit.
export async function giveCodes(env, id) {
  const clientCode = code4(); let crewCode = code4(); while (crewCode === clientCode) crewCode = code4();
  await run(env, `UPDATE "VisitSafety" SET clientCode = COALESCE(clientCode, ?), crewCode = COALESCE(crewCode, ?) WHERE bookingId = ?`, clientCode, crewCode, id);
  return safetyFor(env, id);
}
// The owner sees everything except the link fingerprint. A cleaner never sees the client's
// code: the client has to say it at the door.
export async function safetyMap(env, forCrew) {
  await tables(env);
  const out = {}, reviews = await reviewStates(env);
  for (const s of await all(env, `SELECT * FROM "VisitSafety"`)) {
    out[s.bookingId] = forCrew
      ? { crewCode: s.crewCode, checkInAt: s.checkInAt, checkOutAt: s.checkOutAt, helpAt: s.helpDoneAt ? null : s.helpAt, locked: s.codeTries >= MAX_CODE_TRIES }
      : { idStatus: s.idStatus, idName: s.idName, idCheckedAt: s.idCheckedAt, clientCode: s.clientCode, crewCode: s.crewCode, checkInAt: s.checkInAt, checkOutAt: s.checkOutAt, lateAlertAt: s.lateAlertAt, helpAt: s.helpDoneAt ? null : s.helpAt, locked: s.codeTries >= MAX_CODE_TRIES };
    out[s.bookingId].review = reviews[s.bookingId] || null;
  }
  return out;
}

// ---------- Client's private page ----------
export const client = new Hono();
client.use("*", async (c, next) => { await next(); c.header("Cache-Control", "no-store"); });
// Is online ID checking working? Says nothing about any person.
client.get("/status", rateLimit({ windowMs: 15 * 60 * 1000, max: 30 }), async (c) => c.json(await identityStatus(c.env)));
client.use("*", rateLimit({ windowMs: 15 * 60 * 1000, max: 120 }), async (c, next) => {
  const t = c.req.header("X-Contract-Token") || "", bad = () => c.json({ error: "This link is invalid or has expired" }, 401);
  if (!/^[\w-]{40,60}$/.test(t)) return bad();
  await tables(c.env);
  const s = await one(c.env, `SELECT s.*, b.name, b.service, b.status AS bookingStatus, u.name AS cleaner FROM "VisitSafety" s JOIN "Booking" b ON b.id = s.bookingId LEFT JOIN "User" u ON u.id = b.assignedCleanerId WHERE s.tokenHash = ?`, await sha256(t));
  if (!s || s.tokenExpires < now()) return bad();
  c.set("s", s);
  await next();
});
const first = (n) => String(n || "").trim().split(/\s+/)[0] || null;

client.get("/", (c) => {
  const s = c.get("s"), on = s.bookingStatus === "CONFIRMED";
  return c.json({ name: first(s.name), service: s.service, idStatus: s.idStatus, booking: s.bookingStatus, online: !!c.env.STRIPE_IDENTITY_KEY,
    clientCode: on ? s.clientCode : null, crewCode: on ? s.crewCode : null, cleaner: on ? first(s.cleaner) : null });
});

client.post("/start", async (c) => {
  const s = c.get("s"), { consent } = await c.req.json();
  if (consent !== true) return c.json({ error: "Please agree to the ID check first" }, 400);
  if ([...ID_OK, "review"].includes(s.idStatus)) return c.json({ error: "Your ID has already been checked" }, 409);
  if (!c.env.STRIPE_IDENTITY_KEY) return c.json({ error: "Online ID checks are not open yet. Please ask for an in-person check." }, 503);
  let v = null;
  if (s.stripeSessionId) {
    v = await stripe(c.env, "GET", `/${encodeURIComponent(s.stripeSessionId)}`).catch(() => null);
    if (v && v.status === "canceled") v = null;
  }
  if (!v) v = await stripe(c.env, "POST", "", {
    type: "document", "options[document][require_matching_selfie]": "true", "options[document][require_live_capture]": "true",
    "metadata[booking_id]": s.bookingId, return_url: `${siteUrl(c)}/verify`,
  });
  await run(c.env, `UPDATE "VisitSafety" SET stripeSessionId = ?, idStatus = 'started', idConsentAt = ? WHERE bookingId = ?`, v.id, now(), s.bookingId);
  return c.json({ url: v.url || null });
});

client.post("/refresh", async (c) => {
  const s = c.get("s");
  if (!s.stripeSessionId || !["started", "processing", "retry"].includes(s.idStatus)) return c.json({ idStatus: s.idStatus });
  const v = await stripe(c.env, "GET", `/${encodeURIComponent(s.stripeSessionId)}?expand[]=verified_outputs`);
  // A check made for someone else can never verify this client.
  if (!v.metadata || v.metadata.booking_id !== s.bookingId) return c.json({ error: "ID check not found" }, 400);
  let idStatus = "started", idName = null;
  if (v.status === "verified") {
    const o = v.verified_outputs || {};
    idName = [o.first_name, o.last_name].filter(Boolean).join(" ") || null;
    idStatus = namesMatch(idName, s.name) ? "verified" : "review"; // names differ: the owner decides
  } else if (v.status === "requires_input" && v.last_error) idStatus = "retry";
  else if (v.status === "processing") idStatus = "processing";
  const done = idStatus === "verified" || idStatus === "review";
  await run(c.env, `UPDATE "VisitSafety" SET idStatus = ?, idName = ?, idCheckedAt = ?, idCheckedBy = ? WHERE bookingId = ?`, idStatus, idName, done ? now() : null, done ? "stripe" : null, s.bookingId);
  if (done) sendLater(c, sendEmail(c.env, idCheckAlert(c.env, s, idStatus)));
  return c.json({ idStatus });
});

client.post("/in-person", async (c) => {
  const s = c.get("s");
  if ([...ID_OK, "review"].includes(s.idStatus)) return c.json({ idStatus: s.idStatus });
  if (s.idStatus !== "asked") {
    await run(c.env, `UPDATE "VisitSafety" SET idStatus = 'asked' WHERE bookingId = ?`, s.bookingId);
    sendLater(c, sendEmail(c.env, idCheckAlert(c.env, s, "asked")));
  }
  return c.json({ idStatus: "asked" });
});

// ---------- Owner ----------
export const owner = new Hono();
owner.use("*", requireAuth, requireRole("ADMIN"), requireActiveStaff);
owner.get("/", async (c) => c.json({ ...(await identityStatus(c.env)), phoneLookup: await phoneLookupStatus(c.env), fullAccess: /^sk_/.test(c.env.STRIPE_IDENTITY_KEY || "") }));
// The owner tries the real check on herself. Not tied to a booking; the images are erased once she sees the result.
owner.post("/test", async (c) => {
  if (!c.env.STRIPE_IDENTITY_KEY) return c.json({ error: "off" }, 503);
  try {
    const v = await stripe(c.env, "POST", "", { type: "document", "options[document][require_matching_selfie]": "true", "options[document][require_live_capture]": "true", "metadata[purpose]": "owner_test", return_url: `${siteUrl(c)}/staff/dashboard` });
    return c.json({ id: v.id, url: v.url });
  } catch (e) { return c.json({ error: stripeProblem(e) }, 502); }
});
owner.get("/test/:sid", async (c) => {
  const sid = c.req.param("sid");
  if (!/^vs_\w{1,80}$/.test(sid)) return c.json({ error: "Not found" }, 404);
  const v = await stripe(c.env, "GET", `/${sid}?expand[]=verified_outputs`).catch(() => null);
  if (!v || !v.metadata || v.metadata.purpose !== "owner_test") return c.json({ error: "Not found" }, 404);
  const o = v.verified_outputs || {}, done = v.status === "verified";
  if (done) sendLater(c, stripe(c.env, "POST", `/${sid}/redact`).catch(() => {}));
  return c.json({ state: done ? "verified" : v.status === "processing" ? "processing" : v.last_error ? "retry" : "unfinished", name: done ? [o.first_name, o.last_name].filter(Boolean).join(" ") : null });
});
owner.post("/crew/:userId", async (c) => {
  const id = c.req.param("userId"), { idSeen, background } = await c.req.json();
  if (idSeen !== true || background !== true) return c.json({ error: "Confirm both the photo ID and the background check" }, 400);
  if (!(await one(c.env, `SELECT id FROM "User" WHERE id = ? AND role = 'STAFF'`, id))) return c.json({ error: "Cleaner not found" }, 404);
  await run(c.env, `INSERT INTO "CrewCheck" (userId, checkedAt, checkedBy) VALUES (?,?,?) ON CONFLICT(userId) DO UPDATE SET checkedAt = excluded.checkedAt, checkedBy = excluded.checkedBy`, id, now(), c.get("user").id);
  return c.json({ ok: true });
});
owner.post("/photo-test", photoTest);
owner.use("/:id/*", async (c, next) => {
  const s = await safetyFor(c.env, c.req.param("id"));
  const b = await one(c.env, `SELECT id, userId, name, email, service, status FROM "Booking" WHERE id = ?`, c.req.param("id"));
  if (!b) return c.json({ error: "Booking not found" }, 404);
  // Bookings made before this feature get their record the first time it is needed.
  if (!s) await startSafety(c.env, b);
  c.set("b", b); c.set("s", s || await safetyFor(c.env, b.id));
  await next();
});
// The owner looked at a government photo ID in person or on a video call.
owner.post("/:id/checked", async (c) => {
  const b = c.get("b"), { idName, seen } = await c.req.json();
  const n = String(idName || "").trim();
  if (seen !== true) return c.json({ error: "Please confirm you looked at a government photo ID" }, 400);
  if (!namesMatch(n, n) || n.length > 120) return c.json({ error: "Enter the first and last name on the ID" }, 400);
  await run(c.env, `UPDATE "VisitSafety" SET idStatus = 'in_person', idName = ?, idCheckedAt = ?, idCheckedBy = ? WHERE bookingId = ?`, n, now(), c.get("user").id, b.id);
  return c.json({ ok: true });
});
// The name on the ID was a little different and the owner is satisfied it is the same person.
owner.post("/:id/accept", async (c) => {
  if (c.get("s").idStatus !== "review") return c.json({ error: "There is nothing to accept" }, 409);
  await run(c.env, `UPDATE "VisitSafety" SET idStatus = 'verified', idCheckedBy = ? WHERE bookingId = ?`, c.get("user").id, c.get("b").id);
  return c.json({ ok: true });
});
owner.post("/:id/link", async (c) => {
  const b = c.get("b"), token = newToken();
  await run(c.env, `UPDATE "VisitSafety" SET tokenHash = ?, tokenExpires = ? WHERE bookingId = ?`, await sha256(token), new Date(Date.now() + LINK_DAYS * DAY).toISOString(), b.id);
  const mail = await sendEmail(c.env, idCheckLink(c.env, b, token));
  return c.json({ link: `${siteUrl(c)}/verify#${token}`, emailed: mail.sent });
});
owner.post("/:id/unlock", async (c) => { await run(c.env, `UPDATE "VisitSafety" SET codeTries = 0 WHERE bookingId = ?`, c.get("b").id); return c.json({ ok: true }); });
owner.post("/:id/help-done", async (c) => { await run(c.env, `UPDATE "VisitSafety" SET helpDoneAt = ? WHERE bookingId = ?`, now(), c.get("b").id); return c.json({ ok: true }); });
ownerPhotoRoutes(owner);

// ---------- Crew, for their own approved visits only ----------
export const crew = new Hono();
crew.use("*", requireAuth, requireRole("STAFF", "ADMIN"), requireActiveStaff);
crew.use("/:id/*", async (c, next) => {
  await tables(c.env);
  const s = await one(c.env, `SELECT s.*, b.name, b.phone, b.area, b.service FROM "VisitSafety" s JOIN "Booking" b ON b.id = s.bookingId WHERE s.bookingId = ? AND b.assignedCleanerId = ? AND b.status = 'CONFIRMED'`, c.req.param("id"), c.get("user").id);
  if (!s) return c.json({ error: "This visit is not on your list" }, 404);
  c.set("s", s);
  await next();
});
crew.post("/:id/check-in", async (c) => {
  const s = c.get("s"), given = String((await c.req.json()).code || "").replace(/\D/g, "");
  if (s.checkInAt) return c.json({ checkInAt: s.checkInAt });
  if (!ID_OK.includes(s.idStatus) || !s.clientCode) return c.json({ error: "This visit is not cleared yet. Please call the office." }, 409);
  // Count the try first, so quick repeats can't get extra guesses.
  const t = await run(c.env, `UPDATE "VisitSafety" SET codeTries = codeTries + 1 WHERE bookingId = ? AND codeTries < ?`, s.bookingId, MAX_CODE_TRIES);
  if (!t.meta.changes) return c.json({ error: "Too many wrong codes. Stay outside and call the office." }, 423);
  if (given !== s.clientCode) return c.json({ error: "That code does not match. Stay outside and ask the client to open their confirmation. If it still does not match, call the office." }, 400);
  const at = now();
  await run(c.env, `UPDATE "VisitSafety" SET checkInAt = ?, codeTries = 0 WHERE bookingId = ? AND checkInAt IS NULL`, at, s.bookingId);
  return c.json({ checkInAt: at });
});
crew.post("/:id/check-out", async (c) => {
  const s = c.get("s"), at = now();
  if (!s.checkInAt) return c.json({ error: "You have not checked in yet" }, 409);
  if (s.checkOutAt) return c.json({ checkOutAt: s.checkOutAt });
  // The client approves the room photos first. Someone who asked for help can always leave.
  if (!(s.helpAt && !s.helpDoneAt) && !(await mayLeave(c.env, s.bookingId))) return c.json({ error: "The client has not approved the photos yet. If you feel unsafe, leave now and alert the office." }, 409);
  await run(c.env, `UPDATE "VisitSafety" SET checkOutAt = ? WHERE bookingId = ?`, at, s.bookingId);
  return c.json({ checkOutAt: at });
});
crew.post("/:id/help", async (c) => {
  const s = c.get("s"), at = now();
  await run(c.env, `UPDATE "VisitSafety" SET helpAt = ?, helpDoneAt = NULL WHERE bookingId = ?`, at, s.bookingId);
  const mail = await sendEmail(c.env, helpAlert(c.env, s, c.get("user")));
  return c.json({ helpAt: at, emailed: mail.sent });
});
crewPhotoRoutes(crew);

// ---------- Every 10 minutes ----------
export async function safetySweep(env) {
  await tables(env);
  const hours = Number(env.VISIT_ALERT_HOURS) || 4;
  const late = await all(env, `SELECT s.bookingId, s.checkInAt, b.name, b.phone, b.area, b.service, u.name AS cleaner, u.phone AS cleanerPhone FROM "VisitSafety" s JOIN "Booking" b ON b.id = s.bookingId LEFT JOIN "User" u ON u.id = b.assignedCleanerId WHERE s.checkInAt < ? AND s.checkOutAt IS NULL AND s.lateAlertAt IS NULL AND b.status = 'CONFIRMED' LIMIT 20`, ago(hours * 36e5));
  for (const v of late) {
    await run(env, `UPDATE "VisitSafety" SET lateAlertAt = ? WHERE bookingId = ?`, now(), v.bookingId);
    await sendEmail(env, lateAlert(env, v, hours));
  }
  // Ask Stripe to erase ID photos and selfies once they are no longer needed. The result stays.
  if (env.STRIPE_IDENTITY_KEY) {
    for (const v of await all(env, `SELECT bookingId, stripeSessionId FROM "VisitSafety" WHERE stripeSessionId IS NOT NULL AND redactedAt IS NULL AND COALESCE(idCheckedAt, idConsentAt) < ? LIMIT 10`, ago(ERASE_AFTER_DAYS * DAY))) {
      try { await stripe(env, "POST", `/${encodeURIComponent(v.stripeSessionId)}/redact`); await run(env, `UPDATE "VisitSafety" SET redactedAt = ? WHERE bookingId = ?`, now(), v.bookingId); }
      catch { /* tried again on the next run */ }
    }
  }
}
