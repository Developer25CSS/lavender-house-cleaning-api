// 1099 contractor applications: test -> owner approval -> ID check -> read and sign.
//
// The agreement text is confidential. It lives only in the database (added from
// the staff dashboard), never in this repo or on a public page.
//
// Secret: STRIPE_IDENTITY_KEY, a restricted Stripe key with Identity write access only.
import { Hono } from "hono";
import { getPrisma } from "./prisma.js";
import { requireAuth, requireRole, requireActiveStaff } from "./middleware.js";
import { sendEmail, sendLater, contractorAlert, contractorApproved, contractorSignedAlert, contractorComplete, contractorLogin } from "./email.js";
import { CONTRACTOR_TABLES } from "./contractors-schema.js";
import bcrypt from "bcryptjs";
import { signInviteToken } from "./auth.js";
import { tables as safetyTables, contractorLogins } from "./safety.js";
import { stripe, sha256, newToken, namesMatch } from "./identity.js";
import { rateLimit, isEmail, okStr, cleanStr } from "./security.js";
import { contactProblem } from "./contact-check.js";

const PASS_THRESHOLD = 0.8;
const LINK_HOURS = 24; // owner's rule
const TERM_DAYS = 365;

const now = () => new Date().toISOString();
const db = (c) => c.env.DB;
const one = (c, sql, ...a) => db(c).prepare(sql).bind(...a).first();
const run = (c, sql, ...a) => db(c).prepare(sql).bind(...a).run();

const denver = (d) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Denver", dateStyle: "long" }).format(d);

// Ask Stripe to erase the ID images and selfie once they are no longer needed.
const redact = (env, id) => (id ? stripe(env, "POST", `/${encodeURIComponent(id)}/redact`).catch(() => {}) : Promise.resolve());

const latestAgreement = (c) => one(c, `SELECT version, body FROM "ContractorAgreement" ORDER BY version DESC LIMIT 1`);

// ---------- Public and applicant routes ----------
const app = new Hono();

app.use("*", async (c, next) => { await next(); c.header("Cache-Control", "no-store"); });

// The website only switches to this flow when every piece is in place.
app.get("/status", async (c) => {
  let enabled = false;
  try { enabled = !!c.env.STRIPE_IDENTITY_KEY && !!(await latestAgreement(c)); } catch { /* tables not created yet */ }
  return c.json({ enabled });
});

app.post("/apply", rateLimit({ windowMs: 15 * 60 * 1000, max: 5 }), async (c) => {
  const b = await c.req.json();
  if (b.website) return c.json({ error: "Invalid submission" }, 400);
  const d = b.details || {};
  const keys = ["town", "crew", "years", "insurance", "services", "plan", "message"];
  if (!okStr(b.kind, 60, true) || !okStr(b.name, 120, true) || !okStr(b.business, 160) || !okStr(b.phone, 40, true) || !isEmail(b.email) ||
      !keys.every((k) => okStr(d[k], 1500)) || !Array.isArray(b.answers) || b.answers.length > 100 ||
      !b.answers.every((a) => Number.isInteger(a) && a >= 0 && a < 20)) {
    return c.json({ error: "Missing or invalid application fields" }, 400);
  }
  const bad = await contactProblem(c.env, b);
  if (bad) return c.json(bad, 422);
  const email = b.email.trim().toLowerCase();
  if (await one(c, `SELECT id FROM "ContractorApplication" WHERE email = ?`, email)) {
    return c.json({ error: "An application from this email already exists" }, 409);
  }
  const questions = await getPrisma(c.env).quizQuestion.findMany({ orderBy: { order: "asc" } });
  if (!questions.length || b.answers.length !== questions.length) return c.json({ error: `Expected ${questions.length} answers` }, 400);
  const score = questions.filter((q, i) => b.answers[i] === q.correctIndex).length;
  const passed = score / questions.length >= PASS_THRESHOLD;
  const details = {}; keys.forEach((k) => { details[k] = cleanStr(d[k]); });
  const a = { id: crypto.randomUUID(), name: cleanStr(b.name), business: cleanStr(b.business), email, phone: cleanStr(b.phone) };
  await run(c, `INSERT INTO "ContractorApplication" (id, kind, name, business, phone, email, details, quizScore, quizPassed, createdAt) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    a.id, cleanStr(b.kind), a.name, a.business, a.phone, email, JSON.stringify(details), score, passed ? 1 : 0, now());
  sendLater(c, sendEmail(c.env, contractorAlert(c.env, { ...a, passed })));
  return c.json({ passed }, 201);
});

// Everything below needs the private link's token, sent in a header so it
// never appears in a web address or a server log.
const mine = new Hono();
mine.use("*", rateLimit({ windowMs: 15 * 60 * 1000, max: 120 }), async (c, next) => {
  const t = c.req.header("X-Contract-Token") || "";
  if (!/^[\w-]{40,60}$/.test(t)) return c.json({ error: "This link is invalid or has expired" }, 401);
  const a = await one(c, `SELECT * FROM "ContractorApplication" WHERE tokenHash = ?`, await sha256(t));
  if (!a || !a.tokenExpires || a.tokenExpires < now() || !["APPROVED", "SIGNED"].includes(a.status)) {
    return c.json({ error: "This link is invalid or has expired" }, 401);
  }
  c.set("a", a);
  await next();
});

mine.get("/", (c) => {
  const a = c.get("a");
  return c.json({ name: a.name, business: a.business, status: a.status, idStatus: a.idStatus, party: partyOf(a) });
});

mine.post("/verify", async (c) => {
  const a = c.get("a");
  const { consent } = await c.req.json();
  if (consent !== true) return c.json({ error: "Please agree to the ID check first" }, 400);
  if (a.idStatus === "verified" || a.idStatus === "review") return c.json({ error: "Your ID has already been checked" }, 409);
  // Return to the same address they came from (www or not), where their private link is remembered.
  const allowed = (c.env.CORS_ORIGIN || "").split(",").map((o) => o.trim());
  const origin = c.req.header("Origin");
  const site = allowed.includes(origin) ? origin : (c.env.SITE_URL || "https://www.lavenderhousecleaning.company").replace(/\/$/, "");
  let s = null;
  if (a.stripeSessionId) {
    s = await stripe(c.env, "GET", `/${encodeURIComponent(a.stripeSessionId)}`).catch(() => null);
    if (s && s.status !== "requires_input") s = s.status === "canceled" ? null : s;
  }
  if (!s) {
    s = await stripe(c.env, "POST", "", {
      type: "document", "options[document][require_matching_selfie]": "true", "options[document][require_live_capture]": "true",
      "metadata[application_id]": a.id, return_url: `${site}/contractor-agreement`,
    });
  }
  await run(c, `UPDATE "ContractorApplication" SET stripeSessionId = ?, idStatus = ?, idConsentAt = ? WHERE id = ?`, s.id, "started", now(), a.id);
  return c.json({ url: s.url || null });
});

mine.post("/verify/refresh", async (c) => {
  const a = c.get("a");
  if (!a.stripeSessionId || ["verified", "review"].includes(a.idStatus)) return c.json({ idStatus: a.idStatus });
  const s = await stripe(c.env, "GET", `/${encodeURIComponent(a.stripeSessionId)}?expand[]=verified_outputs`);
  // A session made for someone else can never verify this applicant.
  if (!s.metadata || s.metadata.application_id !== a.id) return c.json({ error: "ID check not found" }, 400);
  let idStatus = "started", idName = null;
  if (s.status === "verified") {
    const v = s.verified_outputs || {};
    idName = [v.first_name, v.last_name].filter(Boolean).join(" ") || null;
    idStatus = namesMatch(idName, a.name) ? "verified" : "review"; // names differ: the owner decides
  } else if (s.status === "requires_input" && s.last_error) idStatus = "retry";
  else if (s.status === "processing") idStatus = "processing";
  await run(c, `UPDATE "ContractorApplication" SET idStatus = ?, idName = ? WHERE id = ?`, idStatus, idName, a.id);
  return c.json({ idStatus });
});

// ---------- Who is signing: a person or a company ----------
const ENTITIES = { llc: "limited liability company", corporation: "corporation", partnership: "partnership", nonprofit: "nonprofit corporation", other: "business" };
const partyOf = (a) => { try { return a.party ? JSON.parse(a.party) : null; } catch { return null; } };

export function readParty(b, personName) {
  const line = (v, max, req) => okStr(v, max, req) && !/[\r\n{}]/.test(v || "");
  if (!b || !["person", "company"].includes(b.type)) return { error: "Choose whether you are signing as yourself or for a company" };
  if (!line(b.street, 120, true) || !line(b.city, 60, true) || !line(b.state, 30, true) || !/^\d{5}(-\d{4})?$/.test(String(b.zip || "").trim())) {
    return { error: "Please enter your full mailing address" };
  }
  const p = { type: b.type, street: cleanStr(b.street), city: cleanStr(b.city), state: cleanStr(b.state), zip: cleanStr(b.zip) };
  if (!line(b.tradeName, 160)) return { error: "Please check the trade name" };
  p.tradeName = cleanStr(b.tradeName);
  if (b.type === "person") return { party: { ...p, legalName: personName } };
  if (!line(b.legalName, 160, true)) return { error: "Please enter the company's legal name" };
  if (!Object.hasOwn(ENTITIES, b.entity)) return { error: "Please choose the type of company" };
  if (!line(b.formedIn, 30, true)) return { error: "Please choose where the company was formed" };
  if (!line(b.title, 80, true)) return { error: "Please enter your title at the company" };
  return { party: { ...p, legalName: cleanStr(b.legalName), entity: b.entity, formedIn: cleanStr(b.formedIn), title: cleanStr(b.title) } };
}

// "Lopez Cleaning LLC, a Colorado limited liability company, doing business as Sparkle, of 12 Main St, Pueblo, Colorado 81003"
export function describeParty(p) {
  const kind = p.type === "person" ? "an individual" : `${/^[AEIOU]/i.test(p.formedIn) && p.formedIn !== "Utah" ? "an" : "a"} ${p.formedIn} ${ENTITIES[p.entity]}`;
  const dba = p.tradeName && p.tradeName.toLowerCase() !== p.legalName.toLowerCase() ? `, doing business as ${p.tradeName}` : "";
  return `${p.legalName}, ${kind}${dba}, of ${p.street}, ${p.city}, ${p.state} ${p.zip}`;
}

function fill(body, party, start) {
  // Functions, so a "$" in a name is never treated as a pattern.
  return body
    .replaceAll("{{CONTRACTOR}}", () => describeParty(party))
    .replaceAll("{{START}}", () => denver(start))
    .replaceAll("{{END}}", () => denver(new Date(start.getTime() + TERM_DAYS * 864e5)));
}

mine.post("/details", async (c) => {
  const a = c.get("a");
  if (a.idStatus !== "verified") return c.json({ error: "Please finish the ID check first" }, 403);
  if (a.status === "SIGNED") return c.json({ error: "This agreement is already signed" }, 409);
  const { party, error } = readParty(await c.req.json(), a.name);
  if (error) return c.json({ error }, 400);
  await run(c, `UPDATE "ContractorApplication" SET party = ? WHERE id = ?`, JSON.stringify(party), a.id);
  return c.json({ party });
});

async function buildDoc(c, a) {
  const g = await latestAgreement(c);
  if (!g) return null;
  const start = a.approvedAt ? new Date(a.approvedAt) : new Date();
  const text = fill(g.body, partyOf(a), start);
  return { version: g.version, text, hash: await sha256(text) };
}

mine.get("/agreement", async (c) => {
  const a = c.get("a");
  if (a.idStatus !== "verified") return c.json({ error: "Please finish the ID check first" }, 403);
  if (!partyOf(a)) return c.json({ error: "Please fill in your details first" }, 409);
  const doc = await buildDoc(c, a);
  if (!doc) return c.json({ error: "The agreement is not ready yet" }, 503);
  if (!a.viewedAt) await run(c, `UPDATE "ContractorApplication" SET viewedAt = ? WHERE id = ?`, now(), a.id);
  return c.json(doc);
});

mine.post("/sign", async (c) => {
  const a = c.get("a");
  const b = await c.req.json();
  if (a.idStatus !== "verified") return c.json({ error: "Please finish the ID check first" }, 403);
  if (a.status === "SIGNED") return c.json({ error: "This agreement is already signed" }, 409);
  if (b.electronic !== true || b.agree !== true) return c.json({ error: "Please tick both boxes to sign" }, 400);
  const party = partyOf(a);
  if (!party) return c.json({ error: "Please fill in your details first" }, 409);
  if (!okStr(b.name, 120, true) || !okStr(b.initials, 6, true)) return c.json({ error: "Please fill in your name and initials" }, 400);
  if (!namesMatch(b.name, a.name)) return c.json({ error: "Please sign with the same name as your application" }, 400);
  const doc = await buildDoc(c, a);
  // Sign exactly the text that was on screen.
  if (!doc || b.hash !== doc.hash) return c.json({ error: "The agreement was updated. Please reload and read it again." }, 409);
  const sig = {
    id: crypto.randomUUID(), version: doc.version, docText: doc.text, docHash: doc.hash, signerName: cleanStr(b.name), signerTitle: party.title || null,
    partyType: party.type, business: party.type === "company" ? party.legalName : party.tradeName || party.legalName, initials: cleanStr(b.initials), signedAt: now(),
  };
  await db(c).batch([
    db(c).prepare(`INSERT INTO "ContractorSignature" (id, applicationId, version, docText, docHash, signerName, signerTitle, business, initials, ip, userAgent, signedAt, partyType) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(sig.id, a.id, sig.version, sig.docText, sig.docHash, sig.signerName, sig.signerTitle, sig.business, sig.initials,
        c.req.header("CF-Connecting-IP") || null, (c.req.header("User-Agent") || "").slice(0, 300), sig.signedAt, sig.partyType),
    db(c).prepare(`UPDATE "ContractorApplication" SET status = 'SIGNED' WHERE id = ?`).bind(a.id),
  ]);
  sendLater(c, Promise.all([
    sendEmail(c.env, contractorSignedAlert(c.env, a, sig)), redact(c.env, a.stripeSessionId),
  ]));
  return c.json(copyOf(sig), 201);
});

const copyOf = (s) => ({
  id: s.id, version: s.version, text: s.docText, hash: s.docHash, signerName: s.signerName, signerTitle: s.signerTitle,
  business: s.business, partyType: s.partyType, initials: s.initials, signedAt: s.signedAt,
  coName: s.coName || null, coTitle: s.coTitle || null, coSignedAt: s.coSignedAt || null,
});
const signatureFor = (c, id) => one(c, `SELECT * FROM "ContractorSignature" WHERE applicationId = ?`, id);

mine.get("/copy", async (c) => {
  const s = await signatureFor(c, c.get("a").id);
  return s ? c.json(copyOf(s)) : c.json({ error: "Not signed yet" }, 404);
});

app.route("/me", mine);

// ---------- Owner routes (ADMIN only) ----------
export const staff = new Hono();
staff.use("*", requireAuth, requireRole("ADMIN"), requireActiveStaff, async (c, next) => {
  // The database record wins over an older login token.
  if (c.get("user").role !== "ADMIN") return c.json({ error: "Not allowed" }, 403);
  await next(); c.header("Cache-Control", "no-store");
});

async function setupTables(c) {
  await db(c).batch(CONTRACTOR_TABLES.map((t) => db(c).prepare(t)));
  // Columns added after the first release.
  for (const [table, col] of [["ContractorApplication", "party"], ["ContractorSignature", "partyType"]]) {
    if (!(await one(c, `SELECT name FROM pragma_table_info('${table}') WHERE name = ?`, col))) await run(c, `ALTER TABLE "${table}" ADD COLUMN "${col}" TEXT`);
  }
}

staff.get("/", async (c) => {
  const ready = await one(c, `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ContractorSignature'`);
  if (!ready) return c.json([]);
  await setupTables(c);
  // ID checks left unfinished 90 days after the link expired: have Stripe erase them.
  if (c.env.STRIPE_IDENTITY_KEY) {
    const cut = new Date(Date.now() - 90 * 864e5).toISOString();
    const old = await db(c).prepare(`SELECT id, stripeSessionId FROM "ContractorApplication" WHERE status = 'APPROVED' AND stripeSessionId IS NOT NULL AND tokenExpires < ? LIMIT 20`).bind(cut).all();
    for (const o of old.results) {
      sendLater(c, redact(c.env, o.stripeSessionId));
      await run(c, `UPDATE "ContractorApplication" SET stripeSessionId = NULL, idStatus = 'none', idName = NULL WHERE id = ?`, o.id);
    }
  }
  const { results } = await db(c).prepare(`SELECT id, kind, name, business, phone, email, details, party, quizScore, quizPassed, status, idStatus, idName, viewedAt, createdAt,
    (SELECT coSignedAt FROM "ContractorSignature" s WHERE s.applicationId = "ContractorApplication".id) AS coSignedAt
    FROM "ContractorApplication" ORDER BY createdAt DESC`).all();
  const logins = Object.fromEntries((await contractorLogins(c.env)).map((l) => [l.applicationId, l]));
  const login = (l) => l ? { email: l.email, ready: l.passwordHash !== l.firstHash, ended: l.employmentStatus === "TERMINATED" } : null;
  return c.json(results.map((a) => ({ ...a, login: login(logins[a.id]), details: JSON.parse(a.details), partyText: partyOf(a) ? describeParty(partyOf(a)) : null, party: undefined, quizPassed: !!a.quizPassed })));
});

staff.get("/agreement", async (c) => {
  const g = await latestAgreement(c).catch(() => null);
  return c.json({ version: g ? g.version : 0, body: g ? g.body : "", idCheckReady: !!c.env.STRIPE_IDENTITY_KEY, emailReady: !!c.env.NEWHIRE_MAIL_PASSWORD });
});

function bodyProblem(body) {
  if (typeof body !== "string" || body.trim().length < 500 || body.length > 60000) return "Paste the full agreement text";
  const left = body.match(/\[(?:contractor|start|end)[^\]]*\]/i) || body.match(/\{\{(?!(?:CONTRACTOR|START|END)\}\})[^}]*\}?\}?/);
  if (left) return `Replace the blank ${left[0]} first`;
  if (!body.includes("{{CONTRACTOR}}")) return "Put {{CONTRACTOR}} where the contractor's name belongs, so each agreement fills in by itself";
  return null;
}

// Shows the owner how the text looks for a person and for a company. Saves nothing.
staff.post("/agreement/preview", async (c) => {
  const { body, type } = await c.req.json();
  const problem = bodyProblem(body);
  if (problem) return c.json({ error: problem }, 400);
  const at = { street: "123 Sample St", city: "Pueblo", state: "Colorado", zip: "81003" };
  const party = type === "company"
    ? { ...at, type, legalName: "Sample Cleaning LLC", entity: "llc", formedIn: "Colorado", title: "Owner" }
    : { ...at, type: "person", legalName: "Sample Person", tradeName: "Sample Cleaning" };
  return c.json({ text: fill(body.trim(), party, new Date()), name: party.legalName });
});

staff.post("/agreement", async (c) => {
  const { body } = await c.req.json();
  const problem = bodyProblem(body);
  if (problem) return c.json({ error: problem }, 400);
  await setupTables(c);
  const r = await run(c, `INSERT INTO "ContractorAgreement" (body, createdAt) VALUES (?, ?)`, body.trim(), now());
  return c.json({ version: r.meta.last_row_id }, 201);
});

const find = (c) => one(c, `SELECT * FROM "ContractorApplication" WHERE id = ?`, c.req.param("id"));

// Approves (or renews the link for) an applicant who passed the test.
staff.post("/:id/approve", async (c) => {
  const a = await find(c);
  if (!a) return c.json({ error: "Applicant not found" }, 404);
  if (!a.quizPassed) return c.json({ error: "This applicant did not pass the test" }, 400);
  const token = newToken();
  await run(c, `UPDATE "ContractorApplication" SET status = CASE WHEN status = 'SIGNED' THEN 'SIGNED' ELSE 'APPROVED' END, tokenHash = ?, tokenExpires = ?, approvedAt = COALESCE(approvedAt, ?) WHERE id = ?`,
    await sha256(token), new Date(Date.now() + LINK_HOURS * 36e5).toISOString(), now(), a.id);
  const sig = a.status === "SIGNED" ? await signatureFor(c, a.id) : null;
  const email = await sendEmail(c.env, sig && sig.coSignedAt ? contractorComplete(c.env, a, sig) : contractorApproved(c.env, a, token));
  return c.json({ token, emailSent: email.sent });
});

staff.post("/:id/reject", async (c) => {
  const a = await find(c);
  if (!a) return c.json({ error: "Applicant not found" }, 404);
  if (a.status === "SIGNED") return c.json({ error: "This contractor has already signed" }, 400);
  await run(c, `UPDATE "ContractorApplication" SET status = 'REJECTED', tokenHash = NULL, tokenExpires = NULL WHERE id = ?`, a.id);
  if (c.env.STRIPE_IDENTITY_KEY) sendLater(c, redact(c.env, a.stripeSessionId));
  return c.json({ ok: true });
});

// For ID checks done in person, or when the ID name differs for a good reason.
staff.post("/:id/accept-id", async (c) => {
  const a = await find(c);
  if (!a || a.status !== "APPROVED") return c.json({ error: "Approve this applicant first" }, 400);
  await run(c, `UPDATE "ContractorApplication" SET idStatus = 'verified', idName = COALESCE(idName, 'Checked by owner') WHERE id = ?`, a.id);
  return c.json({ ok: true });
});

// A contractor's cleaner login. Made only after both sides have signed. The contractor
// sets their own password from a link that works for 2 hours (owner's rule); they still get no visits until the owner clears them.
async function giveLogin(c, a, email) {
  const sig = await signatureFor(c, a.id);
  if (!sig || !sig.coSignedAt) return { error: "Both sides need to sign the agreement first", code: 409 };
  await safetyTables(c.env);
  const prisma = getPrisma(c.env);
  const row = await one(c, `SELECT userId FROM "ContractorLogin" WHERE applicationId = ?`, a.id);
  let user = row ? await prisma.user.findUnique({ where: { id: row.userId } }) : null;
  if (user && user.employmentStatus === "TERMINATED") return { error: "This contractor's access has ended. Set them to Active on the Cleaners tab first.", code: 409 };
  if (!user) {
    // Never turn an account someone else may have opened into a cleaner login.
    if (await prisma.user.findUnique({ where: { email } })) return { error: "That email already has an account here. Ask the contractor for a different email for their login.", code: 409, emailTaken: true };
    const firstHash = await bcrypt.hash(crypto.randomUUID(), 10);
    user = await prisma.user.create({ data: { email, name: a.name, phone: a.phone, passwordHash: firstHash, role: "STAFF", employmentStatus: "ACTIVE" } });
    try {
      await run(c, `INSERT INTO "ContractorLogin" (userId, applicationId, firstHash, createdAt) VALUES (?,?,?,?)`, user.id, a.id, firstHash, now());
    } catch (e) {
      await prisma.user.delete({ where: { id: user.id } });
      return { error: "Their login is already being made. Reload the page.", code: 409 };
    }
  }
  const inviteToken = await signInviteToken(c.env, user.id, user.passwordHash, "2h");
  const mail = await sendEmail(c.env, contractorLogin(c.env, user, inviteToken));
  return { inviteToken, email: user.email, emailSent: mail.sent };
}
staff.post("/:id/login", async (c) => {
  const a = await find(c), given = (await c.req.json()).email;
  if (!a) return c.json({ error: "Applicant not found" }, 404);
  if (given !== undefined && !isEmail(given)) return c.json({ error: "Enter a valid email" }, 400);
  const { code, ...out } = await giveLogin(c, a, String(given || a.email).trim().toLowerCase());
  return c.json(out, code || 200);
});

// Colorado's contractor notice must be signed by both sides, so the owner countersigns.
staff.post("/:id/countersign", async (c) => {
  const { name, title, agree } = await c.req.json();
  if (agree !== true || !okStr(name, 120, true) || !okStr(title, 80, true)) return c.json({ error: "Type your name and title to sign" }, 400);
  const s = await signatureFor(c, c.req.param("id"));
  if (!s) return c.json({ error: "The contractor has not signed yet" }, 400);
  if (s.coSignedAt) return c.json({ error: "Already signed" }, 409);
  Object.assign(s, { coName: cleanStr(name), coTitle: cleanStr(title), coSignedAt: now() });
  await run(c, `UPDATE "ContractorSignature" SET coName = ?, coTitle = ?, coSignedAt = ? WHERE id = ?`, s.coName, s.coTitle, s.coSignedAt, s.id);
  const a = await find(c);
  sendLater(c, sendEmail(c.env, contractorComplete(c.env, a, s)));
  // The signature is already saved, so a login problem can never undo it.
  let login;
  try { login = await giveLogin(c, a, a.email.trim().toLowerCase()); }
  catch (e) { console.error("[contractor login]", e && e.name); login = { error: "The login could not be made. Use Send Login on their card." }; }
  return c.json({ ...copyOf(s), login });
});

staff.get("/:id/copy", async (c) => {
  const s = await signatureFor(c, c.req.param("id"));
  return s ? c.json({ ...copyOf(s), ip: s.ip }) : c.json({ error: "Not signed yet" }, 404);
});

export default app;
