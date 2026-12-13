// Local tests for client and business reviews. They run the real Worker app against an
// in-memory SQLite database (node:sqlite, Node 22.13+) that stands in for D1, using the
// real migration file. Nothing here touches Cloudflare, production data or the network.
//   npm test

import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

import app from "../src/index.js";

// Minimal D1 look-alike: prepare().bind().first()/all()/run().
function makeDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../migrations/0004_reviews.sql", import.meta.url), "utf8"));
  const stmt = (sql, params = []) => ({
    bind: (...p) => stmt(sql, p),
    first: async () => sqlite.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...params).changes) } }),
  });
  return { sqlite, prepare: (sql) => stmt(sql) };
}

const ORIGIN = "https://lavenderhousecleaning.company";
const TOKEN = "test-admin-token-not-a-real-secret";
function envFor(db, extra = {}) {
  return { DB: db, ADMIN_TOKEN: TOKEN, CORS_ORIGIN: ORIGIN + ",https://www.lavenderhousecleaning.company", ...extra };
}
function post(path, body, env, headers = {}) {
  return app.request(path, { method: "POST", headers: { "Content-Type": "application/json", Origin: ORIGIN, ...headers }, body: JSON.stringify(body) }, env);
}
const admin = { Authorization: "Bearer " + TOKEN };
const good = {
  name: "Test Person",
  townOrCompany: "Testville",
  clientType: "home",
  rating: 5,
  body: "This is only a test review written for the automated tests.",
  email: "test.person@example.com",
};
let n = 0;
const unique = (extra = {}) => ({ ...good, email: "test" + ++n + "@example.com", ...extra });

test("a submission is always stored as pending and never shown publicly", async () => {
  const db = makeDb();
  const env = envFor(db);
  const res = await post("/reviews", { ...unique(), status: "approved" }, env);
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.match(data.message, /reviewed by our team/);
  const row = db.sqlite.prepare('SELECT "status" FROM "reviews"').get();
  assert.equal(row.status, "pending");
  const pub = await (await app.request("/reviews", {}, env)).json();
  assert.deepEqual(pub.reviews, []);
});

test("validation: lengths, rating, client type and email", async () => {
  const env = envFor(makeDb());
  const bad = [
    { name: "" }, { name: "A" }, { clientType: "other" }, { clientType: "" }, { rating: 0 }, { rating: 6 },
    { rating: 3.5 }, { rating: "abc" }, { rating: null }, { body: "short" }, { body: "x".repeat(1501) },
    { email: "nope" }, { email: "a@b" }, { email: "" },
  ];
  for (const b of bad) {
    const res = await post("/reviews", unique(b), env);
    assert.equal(res.status, 400, JSON.stringify(b).slice(0, 60));
  }
  assert.equal((await post("/reviews", unique({ townOrCompany: "" }), env)).status, 201);
  const res = await app.request("/reviews", { method: "POST", headers: { "Content-Type": "application/json", Origin: ORIGIN }, body: "not json" }, env);
  assert.equal(res.status, 400);
});

test("honeypot: a filled hidden field looks like success and stores nothing", async () => {
  const db = makeDb();
  const res = await post("/reviews", { ...unique(), website: "http://spam.example" }, envFor(db));
  assert.equal(res.status, 201);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM "reviews"').get().n, 0);
});

test("other origins are refused", async () => {
  const db = makeDb();
  const res = await post("/reviews", unique(), envFor(db), { Origin: "https://evil.example" });
  assert.equal(res.status, 403);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM "reviews"').get().n, 0);
});

test("rate limits: per email per day and a cap on the waiting list", async () => {
  const db = makeDb();
  const env = envFor(db);
  const same = unique();
  assert.equal((await post("/reviews", same, env)).status, 201);
  assert.equal((await post("/reviews", same, env)).status, 201);
  assert.equal((await post("/reviews", same, env)).status, 429);
  const db2 = makeDb();
  for (let i = 0; i < 60; i++) {
    db2.sqlite.prepare('INSERT INTO "reviews" ("id","name","client_type","rating","body","email") VALUES (?,?,?,?,?,?)').run("id" + i, "T", "home", 5, "test body text", "bulk" + i + "@example.com");
  }
  assert.equal((await post("/reviews", unique(), envFor(db2))).status, 429);
});

test("admin routes need the admin token", async () => {
  const env = envFor(makeDb());
  assert.equal((await app.request("/admin/reviews", {}, env)).status, 401);
  assert.equal((await app.request("/admin/reviews", { headers: { Authorization: "Bearer wrong" } }, env)).status, 401);
  assert.equal((await app.request("/admin/reviews/x/approve", { method: "POST", headers: { Authorization: "Bearer wrong" } }, env)).status, 401);
  assert.equal((await app.request("/admin/reviews", { headers: admin }, { ...env, ADMIN_TOKEN: undefined })).status, 503);
  assert.equal((await app.request("/admin/reviews", { headers: admin }, env)).status, 200);
});

test("moderation: approve publishes, reject hides, email never public", async () => {
  const db = makeDb();
  const env = envFor(db);
  const a = unique({ name: "Approved Person" });
  const b = unique({ name: "Rejected Person" });
  await post("/reviews", a, env);
  await post("/reviews", b, env);

  const list = await (await app.request("/admin/reviews?status=pending", { headers: admin }, env)).json();
  assert.equal(list.reviews.length, 2);
  assert.ok(list.reviews[0].email);
  const idA = list.reviews.find((r) => r.name === "Approved Person").id;
  const idB = list.reviews.find((r) => r.name === "Rejected Person").id;

  assert.equal((await app.request("/admin/reviews/" + idA + "/approve", { method: "POST", headers: admin }, env)).status, 200);
  const rej = await app.request("/admin/reviews/" + idB + "/reject", { method: "POST", headers: { ...admin, "Content-Type": "application/json" }, body: JSON.stringify({ reason: "Not a client" }) }, env);
  assert.equal(rej.status, 200);

  const pub = await (await app.request("/reviews", {}, env)).json();
  assert.equal(pub.reviews.length, 1);
  assert.equal(pub.reviews[0].name, "Approved Person");
  assert.equal(pub.reviews[0].clientType, "home");
  assert.equal(pub.reviews[0].rating, 5);
  assert.ok(!JSON.stringify(pub).includes("@example.com"), "email must never be public");
  assert.ok(!("email" in pub.reviews[0]) && !("status" in pub.reviews[0]) && !("rejectReason" in pub.reviews[0]));

  const rejected = await (await app.request("/admin/reviews?status=rejected", { headers: admin }, env)).json();
  assert.equal(rejected.reviews[0].rejectReason, "Not a client");
  assert.equal((await app.request("/admin/reviews/" + idA + "/approve", { method: "POST", headers: admin }, env)).status, 409);
  assert.equal((await app.request("/admin/reviews/nope/approve", { method: "POST", headers: admin }, env)).status, 404);

  // A published review can be taken down again.
  assert.equal((await app.request("/admin/reviews/" + idA + "/reject", { method: "POST", headers: admin }, env)).status, 200);
  assert.equal((await (await app.request("/reviews", {}, env)).json()).reviews.length, 0);
  assert.equal((await app.request("/admin/reviews?status=bogus", { headers: admin }, env)).status, 400);
});

test("review text cannot be edited, by any route or by the database", async () => {
  const db = makeDb();
  const env = envFor(db);
  await post("/reviews", unique(), env);
  const id = db.sqlite.prepare('SELECT "id" FROM "reviews"').get().id;
  for (const m of ["PUT", "PATCH"]) {
    const res = await app.request("/admin/reviews/" + id, { method: m, headers: { ...admin, "Content-Type": "application/json" }, body: JSON.stringify({ body: "changed" }) }, env);
    assert.equal(res.status, 404);
  }
  assert.throws(() => db.sqlite.prepare('UPDATE "reviews" SET "body" = ? WHERE "id" = ?').run("changed", id), /cannot be edited/);
  assert.throws(() => db.sqlite.prepare('UPDATE "reviews" SET "rating" = 1 WHERE "id" = ?').run(id), /cannot be edited/);
});

test("review text is stored as given (the website shows it as plain text)", async () => {
  const db = makeDb();
  const env = envFor(db);
  await post("/reviews", unique({ body: "<script>alert(1)</script> plus enough words" }), env);
  assert.match(db.sqlite.prepare('SELECT "body" FROM "reviews"').get().body, /^<script>/);
});
