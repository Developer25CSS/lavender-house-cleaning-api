// Blocks made-up phone numbers and email addresses on every form (owner, Dec 23, 2026).
// Kind to real people: any real US or Canadian number, a foreign number typed with "+",
// and private relay addresses (Apple, Proton, DuckDuckGo) all pass. If the lookup is down, we let it through.
import { Hono } from "hono";
import { rateLimit, isEmail } from "./security.js";
import { sha256 } from "./identity.js";

const HELP = "If it's right, call or text 442.588.0028 and we'll help.";
export function phoneOk(v) {
  const s = String(v || "").trim().replace(/\s*(?:x|ext\.?|extension)\s*\d+$/i, "");
  let d = s.replace(/\D/g, "");
  if (/^(\d)\1+$/.test(d)) return false;
  if (/^\+(?!1)/.test(s)) return d.length >= 8 && d.length <= 15;
  if (d.length === 11 && d[0] === "1") d = d.slice(1);
  // Area code and next three digits start 2 to 9; x11 codes and N9x area codes are never given out; 555-01xx is for films.
  return /^[2-9][0-8]\d[2-9]\d{6}$/.test(d) && !/^.11/.test(d) && !/^555/.test(d) && !/^...(?:.11|555(?:01|1212))/.test(d) && !/^...(\d)\1{6}$/.test(d);
}
const THROWAWAY = new Set("mailinator.com guerrillamail.com guerrillamail.net guerrillamail.org guerrillamailblock.com sharklasers.com grr.la 10minutemail.com 10minutemail.net 10minemail.com temp-mail.org temp-mail.io tempmail.com tempmail.net tempmail.dev tempmailo.com tempr.email yopmail.com yopmail.fr yopmail.net throwawaymail.com trashmail.com trashmail.de trashmail.net getnada.com nada.email maildrop.cc dispostable.com fakeinbox.com fakemailgenerator.com mailnesia.com mintemail.com mohmal.com moakt.com emailondeck.com discard.email discardmail.com spamgourmet.com mytemp.email burnermail.io mailcatch.com inboxkitten.com tempinbox.com tmpmail.org tmpmail.net 33mail.com mail.tm mail7.io harakirimail.com spam4.me".split(" "));
const MADE_UP = /(^|\.)(example\.(com|net|org)|test\.com|email\.com\.com|domain\.com|asdf\.com|fake\.com|none\.com|noemail\.com|test|example|invalid|localhost)$/;
const TYPO = { "gmial.com": "gmail.com", "gmai.com": "gmail.com", "gamil.com": "gmail.com", "gnail.com": "gmail.com", "gmail.co": "gmail.com", "gmail.con": "gmail.com", "gmail.cm": "gmail.com", "yaho.com": "yahoo.com", "yahooo.com": "yahoo.com", "yahoo.con": "yahoo.com", "hotmial.com": "hotmail.com", "hotmai.com": "hotmail.com", "hotmail.con": "hotmail.com", "outlok.com": "outlook.com", "outlook.con": "outlook.com", "iclod.com": "icloud.com", "icloud.con": "icloud.com" };

// Only the part after the @ is looked up, never the person's address.
const seen = new Map();
async function lookup(domain, type) {
  const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=${type}`, { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(2500) });
  if (!r.ok) throw new Error("dns");
  return r.json();
}
async function takesMail(domain) {
  if (seen.has(domain)) return seen.get(domain);
  let ok = true;
  try {
    const mx = await lookup(domain, "MX");
    const list = (mx.Answer || []).filter((a) => a.type === 15).map((a) => a.data.trim());
    if (mx.Status === 3) ok = false;
    else if (mx.Status !== 0) return true;
    else if (list.length) ok = !list.every((m) => /^\d+\s+\.?$/.test(m)); // "." means: no mail here
    else ok = ((await lookup(domain, "A")).Answer || []).some((a) => a.type === 1);
  } catch { return true; }
  if (seen.size > 2000) seen.clear();
  seen.set(domain, ok);
  return ok;
}

// ---------- Internet numbers: Google Voice, TextNow and similar apps ----------
// The number alone can't show this, so Twilio Lookup says what kind of line it is (about a cent each).
// Off until the owner saves TWILIO_KEY_SID and TWILIO_KEY_SECRET (a restricted key: Lookup, read only).
// "nonFixedVoip" and other lines nobody answers are blocked. "fixedVoip" is a home phone from a cable company: allowed.
const BLOCKED_LINES = ["nonFixedVoip", "tollFree", "premium", "sharedCost", "uan", "voicemail", "pager"];
const DAILY_LOOKUPS = 300; // a flood of fake requests can't run up the bill
const e164 = (v) => { const s = String(v).trim().replace(/\s*(?:x|ext\.?|extension)\s*\d+$/i, ""), d = s.replace(/\D/g, ""); return /^\+(?!1)/.test(s) ? "+" + d : "+1" + d.slice(-10); };
const lookupOn = (env) => !!(env && env.TWILIO_KEY_SID && env.TWILIO_KEY_SECRET);
function twilio(env, number, fields) {
  return fetch(`${env.TWILIO_API_BASE || "https://lookups.twilio.com"}/v2/PhoneNumbers/${encodeURIComponent(number)}${fields ? "?Fields=line_type_intelligence" : ""}`, {
    headers: { Authorization: "Basic " + btoa(`${env.TWILIO_KEY_SID.trim()}:${env.TWILIO_KEY_SECRET.trim()}`) }, signal: AbortSignal.timeout(4000) });
}
let ready = null;
const table = (env) => (ready = ready || env.DB.prepare(`CREATE TABLE IF NOT EXISTS "PhoneLine" ("hash" TEXT NOT NULL PRIMARY KEY, "kind" TEXT NOT NULL, "at" TEXT NOT NULL)`).run().catch((e) => { ready = null; throw e; }));
async function lineKind(env, phone) {
  if (!lookupOn(env)) return "unknown";
  try {
    await table(env);
    // Only a scrambled copy of the number and its line type are kept, so nobody is looked up twice in 90 days.
    const number = e164(phone), hash = await sha256(env.JWT_SECRET + number), ago = (days) => new Date(Date.now() - days * 864e5).toISOString();
    const known = await env.DB.prepare(`SELECT kind FROM "PhoneLine" WHERE hash = ? AND at > ?`).bind(hash, ago(90)).first();
    if (known) return known.kind;
    if ((await env.DB.prepare(`SELECT COUNT(*) AS n FROM "PhoneLine" WHERE at > ?`).bind(ago(1)).first()).n >= DAILY_LOOKUPS) return "unknown";
    const r = await twilio(env, number, true);
    if (!r.ok) { console.error("[phone lookup]", r.status); return "unknown"; }
    const d = await r.json(), l = d.line_type_intelligence, kind = d.valid === false ? "invalid" : (l && !l.error_code && l.type) || "unknown";
    await env.DB.batch([env.DB.prepare(`DELETE FROM "PhoneLine" WHERE at < ?`).bind(ago(90)), env.DB.prepare(`INSERT OR REPLACE INTO "PhoneLine" (hash, kind, at) VALUES (?,?,?)`).bind(hash, kind, new Date().toISOString())]);
    return kind;
  } catch (e) { console.error("[phone lookup]", e && e.name); return "unknown"; }
}
// For the owner's dashboard. The plain lookup is not charged.
let last = null;
export async function phoneLookupStatus(env) {
  if (!lookupOn(env)) return "off";
  if (last && last.at > Date.now() - 12e4) return last.s;
  let s = "problem";
  try { s = (await twilio(env, "+14425880028", false)).ok ? "on" : "problem"; } catch { /* stays "problem" */ }
  last = { at: Date.now(), s };
  return s;
}

// Returns null when all is well, or { error, field } to show the visitor.
export async function contactProblem(env, { phone, email }, { phoneRequired = true } = {}) {
  if (phone ? !phoneOk(phone) : phoneRequired) return { error: `Please enter a working phone number with its area code. ${HELP}`, field: "phone" };
  if (!isEmail(String(email || "").trim())) return { error: "Please enter a valid email.", field: "email" };
  const [name, domain] = email.trim().toLowerCase().split("@");
  if (TYPO[domain]) return { error: `Please check your email. Did you mean ${TYPO[domain]}?`, field: "email" };
  if (THROWAWAY.has(domain)) return { error: "Please use an email you check often. We send your confirmation there.", field: "email" };
  if (MADE_UP.test(domain) || /^(asdf+|qwerty|noemail|no-?email|none|fake|test@?)$/.test(name) || !(await takesMail(domain))) return { error: `That email doesn't seem to work. Please check the spelling. ${HELP}`, field: "email" };
  if (phone) {
    const kind = await lineKind(env, phone);
    if (kind === "invalid") return { error: `That phone number isn't in service. Please check it. ${HELP}`, field: "phone" };
    if (BLOCKED_LINES.includes(kind)) return { error: "Please use a mobile or home phone number. For everyone's safety, we don't accept internet or app numbers like Google Voice or TextNow. Is this your only number? Call or text 442.588.0028 and we'll help.", field: "phone" };
  }
  return null;
}

// Forms that ask more questions afterward check here first, so nobody finishes a quiz and then gets stopped.
const app = new Hono();
app.post("/", rateLimit({ windowMs: 15 * 60 * 1000, max: 30 }), async (c) => {
  const { phone, email } = await c.req.json();
  const bad = await contactProblem(c.env, { phone, email });
  return bad ? c.json(bad, 422) : c.json({ ok: true });
});
export default app;
