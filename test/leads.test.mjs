// Local tests for lead intake. They run the real Worker app against an in-memory
// SQLite database (node:sqlite, Node 22.13+) that stands in for D1, using the real
// migration file. Nothing here touches Cloudflare, production data or the network.
//   npm test

import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

import app from "../src/index.js";
import { classifyArea, estimate, buildDraft, lintDraft } from "../src/leadLogic.js";

// Minimal D1 look-alike: prepare().bind().first()/all()/run() and batch().
function makeDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  sqlite.exec(readFileSync(new URL("../migrations/0001_create_leads.sql", import.meta.url), "utf8"));
  const stmt = (sql, params = []) => ({
    bind: (...p) => stmt(sql, p),
    first: async () => sqlite.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...params).changes) } }),
  });
  return {
    sqlite,
    prepare: (sql) => stmt(sql),
    batch: async (stmts) => {
      sqlite.exec("BEGIN");
      try { for (const s of stmts) await s.run(); sqlite.exec("COMMIT"); } catch (e) { sqlite.exec("ROLLBACK"); throw e; }
      return [];
    },
  };
}

const ORIGIN = "https://lavenderhousecleaning.company";
const TOKEN = "test-admin-token-not-a-real-secret";
function envFor(db, extra = {}) {
  return { DB: db, ADMIN_TOKEN: TOKEN, CORS_ORIGIN: ORIGIN + ",https://www.lavenderhousecleaning.company", ...extra };
}
function post(path, body, env, headers = {}) {
  return app.request(path, { method: "POST", headers: { "Content-Type": "application/json", Origin: ORIGIN, ...headers }, body: JSON.stringify(body) }, env);
}
const good = { name: "Test Person", email: "test.person@example.com", phone: "719-555-0100", zip: "81003", service: "standard", bedrooms: 3, addons: ["oven"] };

test("area classification", () => {
  assert.equal(classifyArea({ zip: "81003" }), "core");
  assert.equal(classifyArea({ zip: "81303" }), "core");
  assert.equal(classifyArea({ zip: "80863" }), "core");
  assert.equal(classifyArea({ zip: "80903" }), "colorado");
  assert.equal(classifyArea({ zip: "80922", state: "CO" }), "colorado");
  assert.equal(classifyArea({ zip: "10001" }), "outside");
  assert.equal(classifyArea({ zip: "81003", state: "TX" }), "outside");
  assert.equal(classifyArea({ town: "Pueblo West" }), "core");
  assert.equal(classifyArea({}), "unknown");
});

test("estimates follow the price tables", () => {
  assert.equal(estimate({ service: "standard", bedrooms: 3, addons: ["oven"] }).total, 285 + 40);
  assert.equal(estimate({ service: "basic", bedrooms: 1 }).total, 150);
  assert.equal(estimate({ service: "deep", bedrooms: 4 }).total, 485);
  assert.equal(estimate({ service: "move", bedrooms: 2 }).total, 380);
  assert.equal(estimate({ service: "airbnb", bedrooms: 2 }).total, 180);
  assert.equal(estimate({ service: "office", sqft: 1500 }).total, 325);
});

test("custom quotes need the owner's OK", () => {
  for (const input of [
    { service: "basic", bedrooms: 5 },
    { service: "basic", bedrooms: 3, luxury: true },
    { service: "office", sqft: 2500 },
    { service: "custom" },
    { service: "basic", bedrooms: 2, message: "We need carpet extraction too" },
    { service: "basic", bedrooms: 2, addons: ["unknown-addon"] },
  ]) {
    const e = estimate(input);
    assert.equal(e.needsOwnerApproval, true, JSON.stringify(input));
    assert.equal(e.total, null);
  }
  assert.deepEqual(estimate({ service: "basic" }).missing, ["home size (bedrooms)"]);
});

test("drafts: all area groups pass the wording rules and use the single phone value", () => {
  for (const areaStatus of ["core", "colorado", "outside", "unknown"]) {
    for (const est of [estimate({ service: "standard", bedrooms: 3 }), estimate({ service: "basic", bedrooms: 6 }), estimate({ service: "basic" })]) {
      const d = buildDraft({ lead: { name: "Jo Lee", service: "standard", bedrooms: 3, areaStatus }, est });
      assert.deepEqual(lintDraft(d.body), [], areaStatus + "\n" + d.body);
      assert.deepEqual(lintDraft(d.subject.replace(/$/, "\nLavender House Cleaning")).filter((p) => !p.includes("wording")), []);
      assert.match(d.body, /442\.588\.0028/);
      assert.match(d.body, /info@lavenderhousecleaning\.company/);
    }
  }
  const core = buildDraft({ lead: { name: "Ann Lee", service: "standard", bedrooms: 3, areaStatus: "core" }, est: estimate({ service: "standard", bedrooms: 3 }) });
  assert.match(core.body, /Great news, we serve your area/);
  assert.match(core.body, /Estimate total: \$285/);
  assert.match(core.body, /Deposit to book \(50%\): \$142\.50/);
  assert.match(core.body, /weekly or biweekly/);
  assert.match(core.body, /buy\.stripe\.com/);
  assert.match(buildDraft({ lead: { name: "A", areaStatus: "colorado" }, est: estimate({}) }).body, /We're growing near you/);
  assert.match(buildDraft({ lead: { name: "A", areaStatus: "outside" }, est: estimate({}) }).body, /Coming soon to your area/);
});

test("a draft that fails the wording check is flagged for the owner", async () => {
  const db = makeDb();
  await post("/api/leads", { ...good, name: "Free Spirit" }, envFor(db));
  const lead = db.sqlite.prepare("SELECT * FROM leads").get();
  assert.equal(lead.needs_owner_approval, 1);
  assert.match(lead.approval_reasons, /wording check/);
});

test("POST /api/leads stores a core-area lead and a pending draft", async () => {
  const db = makeDb();
  const res = await post("/api/leads", good, envFor(db));
  assert.equal(res.status, 201);
  const json = await res.json();
  assert.equal(json.areaStatus, "core");
  assert.equal(json.message, "Great news, we serve your area!");
  assert.equal(json.needsOwnerApproval, false);
  assert.equal(JSON.stringify(json).includes("test.person"), false, "response must not echo contact details");
  assert.equal(res.headers.get("access-control-allow-origin"), ORIGIN);
  const lead = db.sqlite.prepare("SELECT * FROM leads").get();
  assert.equal(lead.status, "new");
  assert.equal(lead.estimated_value, 325);
  assert.equal(lead.area_status, "core");
  assert.equal(lead.email, "test.person@example.com");
  const draft = db.sqlite.prepare("SELECT * FROM lead_reply_drafts").get();
  assert.equal(draft.status, "pending_approval");
  assert.equal(draft.lead_id, lead.id);
  assert.equal(draft.approved_at, null);
  assert.match(draft.body, /Estimate total: \$325/);
});

test("rest of Colorado, outside Colorado and unknown areas are still stored", async () => {
  const db = makeDb();
  const a = await (await post("/api/leads", { ...good, email: "a@example.com", zip: "80903" }, envFor(db))).json();
  const b = await (await post("/api/leads", { ...good, email: "b@example.com", zip: "10001" }, envFor(db))).json();
  const c = await (await post("/api/leads", { name: "Nina", email: "c@example.com" }, envFor(db))).json();
  assert.equal(a.areaStatus, "colorado");
  assert.equal(a.message, "We're growing near you!");
  assert.equal(b.areaStatus, "outside");
  assert.equal(b.message, "Coming soon to your area!");
  assert.equal(c.areaStatus, "unknown");
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM leads").get().n, 3);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM lead_reply_drafts").get().n, 3);
});

test("custom quote lead is flagged and gets a holding draft", async () => {
  const db = makeDb();
  const json = await (await post("/api/leads", { ...good, bedrooms: 5 }, envFor(db))).json();
  assert.equal(json.needsOwnerApproval, true);
  const lead = db.sqlite.prepare("SELECT * FROM leads").get();
  assert.equal(lead.needs_owner_approval, 1);
  assert.equal(lead.estimated_value, null);
  assert.match(db.sqlite.prepare("SELECT body FROM lead_reply_drafts").get().body, /preparing your custom quote/);
});

test("validation", async () => {
  const db = makeDb();
  const env = envFor(db);
  assert.equal((await post("/api/leads", { ...good, name: "" }, env)).status, 400);
  assert.equal((await post("/api/leads", { ...good, email: "nope" }, env)).status, 400);
  assert.equal((await post("/api/leads", { ...good, phone: "12" }, env)).status, 400);
  assert.equal((await post("/api/leads", { ...good, service: "free-clean" }, env)).status, 400);
  assert.equal((await post("/api/leads", { ...good, bedrooms: "lots" }, env)).status, 400);
  const bad = await app.request("/api/leads", { method: "POST", headers: { "Content-Type": "application/json", Origin: ORIGIN }, body: "{oops" }, env);
  assert.equal(bad.status, 400);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM leads").get().n, 0);
});

test("origin check, honeypot and rate limit", async () => {
  const db = makeDb();
  const env = envFor(db);
  assert.equal((await post("/api/leads", good, env, { Origin: "https://evil.example" })).status, 403);
  const pot = await post("/api/leads", { ...good, website: "http://spam.example" }, env);
  assert.equal(pot.status, 201);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM leads").get().n, 0);
  for (let i = 0; i < 3; i++) assert.equal((await post("/api/leads", good, env)).status, 201);
  assert.equal((await post("/api/leads", good, env)).status, 429);
});

test("admin routes: closed without a token, work with it", async () => {
  const db = makeDb();
  const env = envFor(db);
  await post("/api/leads", good, env);
  const unconfigured = await app.request("/api/admin/lead-drafts", {}, { DB: db });
  assert.equal(unconfigured.status, 503);
  assert.equal((await app.request("/api/admin/lead-drafts", {}, env)).status, 401);
  assert.equal((await app.request("/api/admin/lead-drafts", { headers: { Authorization: "Bearer wrong" } }, env)).status, 401);

  const auth = { Authorization: "Bearer " + TOKEN };
  const list = await (await app.request("/api/admin/lead-drafts", { headers: auth }, env)).json();
  assert.equal(list.drafts.length, 1);
  assert.equal(list.drafts[0].status, "pending_approval");
  const id = list.drafts[0].id;

  const ok = await app.request("/api/admin/lead-drafts/" + id + "/approve", { method: "POST", headers: auth }, env);
  assert.equal(ok.status, 200);
  const row = db.sqlite.prepare("SELECT * FROM lead_reply_drafts WHERE id = ?").get(id);
  assert.equal(row.status, "approved");
  assert.ok(row.approved_at);
  assert.equal((await app.request("/api/admin/lead-drafts/" + id + "/approve", { method: "POST", headers: auth }, env)).status, 409);
  assert.equal((await app.request("/api/admin/lead-drafts/" + id + "/reject", { method: "POST", headers: auth }, env)).status, 409);
  assert.equal((await app.request("/api/admin/lead-drafts/nope/approve", { method: "POST", headers: auth }, env)).status, 404);
  assert.equal((await (await app.request("/api/admin/lead-drafts", { headers: auth }, env)).json()).drafts.length, 0);
  assert.equal((await (await app.request("/api/admin/lead-drafts?status=approved", { headers: auth }, env)).json()).drafts.length, 1);
});

test("reject marks the draft rejected", async () => {
  const db = makeDb();
  const env = envFor(db);
  await post("/api/leads", good, env);
  const auth = { Authorization: "Bearer " + TOKEN };
  const id = db.sqlite.prepare("SELECT id FROM lead_reply_drafts").get().id;
  assert.equal((await app.request("/api/admin/lead-drafts/" + id + "/reject", { method: "POST", headers: auth }, env)).status, 200);
  const row = db.sqlite.prepare("SELECT * FROM lead_reply_drafts").get();
  assert.equal(row.status, "rejected");
  assert.ok(row.rejected_at);
});

test("logs contain ids only, never customer details", async () => {
  const db = makeDb();
  const env = envFor(db);
  const seen = [];
  const orig = { log: console.log, error: console.error };
  console.log = (...a) => seen.push(a.join(" "));
  console.error = (...a) => seen.push(a.join(" "));
  try {
    await post("/api/leads", { ...good, message: "secret message text" }, env);
    const id = db.sqlite.prepare("SELECT id FROM lead_reply_drafts").get().id;
    await app.request("/api/admin/lead-drafts/" + id + "/approve", { method: "POST", headers: { Authorization: "Bearer " + TOKEN } }, env);
  } finally { Object.assign(console, orig); }
  const all = seen.join("\n");
  assert.ok(all.includes("[leads]"));
  for (const secret of ["Test Person", "test.person", "555-0100", "secret message", "81003"]) assert.equal(all.includes(secret), false, secret);
});
