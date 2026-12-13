// Local tests for the hiring questionnaire, fit score, migrations and /api/apply.
// Nothing here touches Cloudflare, production data or the network:
//   - the migration tests use an in-memory SQLite database (node:sqlite),
//   - the route tests use a fake database object, so no application is ever saved anywhere.
//   npm run test:hiring

import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { Hono } from "hono";

import { validateProfile, computeFit, cleanSource, TOP_MIN, REVIEW_MIN } from "../src/hiring.js";
import { createQuizRoutes } from "../src/quiz.js";
import { applicationReceived, newApplicationAlert, notSelected, welcomeNewHire } from "../src/email.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

const goodProfile = () => ({
  workAreas: ["Pueblo", "Briargate"],
  availDays: ["MON", "TUE", "WED", "THU", "FRI"],
  availTimes: ["MORNING", "AFTERNOON"],
  schedule: "FULL_TIME",
  weekends: "SOMETIMES",
  transport: "YES",
  startTiming: "IMMEDIATELY",
  pets: "YES",
  insurance: "HAVE",
  experience: "Two years with a local cleaning company.",
  ack1099: true,
  backgroundConsent: true,
  contactConsent: true,
  source: "cl-pueblo",
});

// ---------- validation ----------

test("a complete questionnaire is accepted and cleaned", () => {
  const r = validateProfile({ ...goodProfile(), source: " CL Pueblo!! ", experience: "  lots\n\tof   spaces " });
  assert.equal(r.ok, true);
  assert.equal(r.value.source, "clpueblo");
  assert.equal(r.value.experience, "lots of spaces");
  assert.equal(r.value.workAreaOther, null);
});

test("experience is optional and capped at 500 characters", () => {
  assert.equal(validateProfile({ ...goodProfile(), experience: "" }).value.experience, null);
  assert.equal(validateProfile({ ...goodProfile(), experience: "x".repeat(900) }).value.experience.length, 500);
});

test("source tag is short, lowercase and safe", () => {
  assert.equal(cleanSource("Indeed"), "indeed");
  assert.equal(cleanSource("<script>"), "script");
  assert.equal(cleanSource(""), null);
  assert.equal(cleanSource(undefined), null);
  assert.equal(cleanSource("a".repeat(100)).length, 40);
});

test("unknown towns and days are dropped; each question must be answered", () => {
  const r = validateProfile({ ...goodProfile(), workAreas: ["Pueblo", "Atlantis"], availDays: ["MON", "FUNDAY"] });
  assert.deepEqual(r.value.workAreas, ["Pueblo"]);
  assert.deepEqual(r.value.availDays, ["MON"]);
  for (const key of ["workAreas", "availDays", "availTimes", "schedule", "weekends", "transport", "startTiming", "pets", "insurance"]) {
    const p = goodProfile();
    delete p[key];
    const bad = validateProfile(p);
    assert.equal(bad.ok, false, key);
    assert.match(bad.error, /^Please /, key);
  }
  assert.equal(validateProfile(null).ok, false);
  assert.equal(validateProfile({ ...goodProfile(), transport: "MAYBE" }).ok, false);
});

test("the three acknowledgements must be exactly true", () => {
  for (const key of ["ack1099", "backgroundConsent", "contactConsent"]) {
    for (const bad of [false, "true", 1, undefined]) {
      assert.equal(validateProfile({ ...goodProfile(), [key]: bad }).ok, false, key + " " + bad);
    }
  }
});

test("other nearby community keeps its short note", () => {
  const r = validateProfile({ ...goodProfile(), workAreas: ["Other nearby Colorado community"], workAreaOther: "Fountain" });
  assert.equal(r.value.workAreaOther, "Fountain");
});

// ---------- fit score ----------

test("fit score: strongest match is TOP and the parts add up", () => {
  const p = validateProfile(goodProfile()).value;
  const fit = computeFit({ quizScore: 30, quizTotal: 30, quizPassed: true, profile: p });
  assert.deepEqual(fit.parts, { quiz: 50, transport: 15, area: 10, start: 10, availability: 9, insurance: 5 });
  assert.equal(fit.score, 99);
  assert.equal(fit.status, "TOP");
});

test("fit score: a lighter match goes to REVIEW", () => {
  const p = validateProfile({ ...goodProfile(), transport: "BEFORE_START", startTiming: "WITHIN_TWO_WEEKS", insurance: "WILL_GET", availDays: ["SAT", "SUN"], schedule: "PART_TIME", weekends: "YES" }).value;
  const fit = computeFit({ quizScore: 24, quizTotal: 30, quizPassed: true, profile: p });
  assert.ok(fit.score >= REVIEW_MIN && fit.score < TOP_MIN, "score " + fit.score);
  assert.equal(fit.status, "REVIEW");
});

test("fit score: not passing the quiz keeps the application on file as NOT_MOVING_FORWARD", () => {
  const p = validateProfile(goodProfile()).value;
  const fit = computeFit({ quizScore: 7, quizTotal: 30, quizPassed: false, profile: p });
  assert.equal(fit.status, "NOT_MOVING_FORWARD");
});

test("fit score: other-community area earns fewer area points, and scores stay within 0-100", () => {
  const core = validateProfile(goodProfile()).value;
  const other = validateProfile({ ...goodProfile(), workAreas: ["Other nearby Colorado community"] }).value;
  const a = computeFit({ quizScore: 30, quizTotal: 30, quizPassed: true, profile: core });
  const b = computeFit({ quizScore: 30, quizTotal: 30, quizPassed: true, profile: other });
  assert.equal(a.parts.area, 10);
  assert.equal(b.parts.area, 5);
  for (const f of [a, b, computeFit({ quizScore: 99, quizTotal: 30, quizPassed: true, profile: core })]) {
    assert.ok(f.score >= 0 && f.score <= 100);
  }
});

// ---------- migrations (in-memory SQLite, never D1) ----------

function baseDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(read("../prisma/migrations.sql"));
  db.exec("INSERT INTO Applicant (id, name, email, phone, payTrack, answers, quizScore, quizPassed) VALUES ('old1','Test Person','old@example.invalid','5550100','OWN_SUPPLIES','[1]',30,1)");
  return db;
}

test("migration 0002 adds the columns and leaves existing applicants untouched", () => {
  const db = baseDb();
  db.exec(read("../migrations/0002_applicant_fit.sql"));
  const cols = db.prepare("PRAGMA table_info(Applicant)").all().map((c) => c.name);
  for (const c of ["workAreas", "workAreaOther", "availDays", "availTimes", "schedule", "weekends", "transport", "startTiming", "experience", "pets", "ack1099", "backgroundConsent", "contactConsent", "insurance", "source", "fitScore", "fitStatus", "fitDetail"]) {
    assert.ok(cols.includes(c), "missing column " + c);
  }
  const old = db.prepare("SELECT * FROM Applicant WHERE id = 'old1'").get();
  assert.equal(old.fitScore, null);
  assert.equal(old.fitStatus, null);
  assert.equal(old.status, "PENDING");
  assert.equal(old.quizScore, 30);
});

test("every Prisma Applicant field has a column after the migration", () => {
  const db = baseDb();
  db.exec(read("../migrations/0002_applicant_fit.sql"));
  const cols = new Set(db.prepare("PRAGMA table_info(Applicant)").all().map((c) => c.name));
  const model = read("../prisma/schema.prisma").split("model Applicant {")[1].split("\n}\n")[0];
  const fields = model.split("\n").map((l) => l.trim()).filter((l) => /^[a-zA-Z]\w*\s+\w+/.test(l) && !l.startsWith("//")).map((l) => l.split(/\s+/)[0]);
  assert.ok(fields.length >= 25);
  for (const f of fields) assert.ok(cols.has(f), "schema field without column: " + f);
});

test("migration 0003 fixes the quiz wording and is safe to run twice", () => {
  const db = baseDb();
  const choices = JSON.stringify(["Refuse rudely and leave", "Just do it for free to keep them happy", "Politely explain the scope"]);
  db.prepare("INSERT INTO QuizQuestion (id, text, choices, correctIndex, category, \"order\") VALUES ('q1','Scope question', ?, 2, 'SCENARIO', 1)").run(choices);
  db.exec(read("../migrations/0003_quiz_wording.sql"));
  db.exec(read("../migrations/0003_quiz_wording.sql"));
  const after = JSON.parse(db.prepare("SELECT choices FROM QuizQuestion WHERE id = 'q1'").get().choices);
  assert.deepEqual(after, ["Refuse rudely and leave", "Just do the extra work unpaid to keep them happy", "Politely explain the scope"]);
});

// ---------- POST /api/apply with a fake database ----------

function questions() {
  return Array.from({ length: 30 }, (_, i) => ({ id: "q" + i, text: "Q" + i, choices: JSON.stringify(["a", "b", "c", "d"]), correctIndex: 1, category: "GENERAL", order: i }));
}

function makeApp(existing = []) {
  const created = [];
  const db = {
    quizQuestion: { findMany: async () => questions() },
    applicant: {
      findUnique: async ({ where }) => existing.find((a) => a.email === where.email) || null,
      create: async ({ data }) => { const row = { id: "new" + created.length, createdAt: new Date(), status: "PENDING", ...data }; created.push(row); return row; },
    },
  };
  const app = new Hono();
  app.route("/api", createQuizRoutes(() => db));
  return { app, created };
}

let ipCounter = 0;
async function post(app, body) {
  const res = await app.request("/api/apply", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113." + (++ipCounter % 250) },
    body: JSON.stringify(body),
  }, {});
  return { status: res.status, body: await res.json() };
}

const base = (extra = {}) => ({ name: "Test Person", email: "Test.Person@Example.invalid", phone: "5550100", payTrack: "OWN_SUPPLIES", answers: Array(30).fill(1), profile: goodProfile(), ...extra });

test("apply: saves the questionnaire and fit score, returns only pass/fail", async () => {
  const { app, created } = makeApp();
  const r = await post(app, base());
  assert.equal(r.status, 201);
  assert.deepEqual(r.body, { passed: true });
  const row = created[0];
  assert.equal(row.email, "test.person@example.invalid");
  assert.deepEqual(JSON.parse(row.workAreas), ["Pueblo", "Briargate"]);
  assert.equal(row.insurance, "HAVE");
  assert.equal(row.source, "cl-pueblo");
  assert.equal(row.ack1099, true);
  assert.equal(row.fitStatus, "TOP");
  assert.equal(row.fitScore, 99);
  assert.equal(JSON.parse(row.fitDetail).quiz, 50);
});

test("apply: a low quiz score is saved and kept on file", async () => {
  const { app, created } = makeApp();
  const r = await post(app, base({ answers: Array(30).fill(0) }));
  assert.equal(r.status, 201);
  assert.deepEqual(r.body, { passed: false });
  assert.equal(created[0].fitStatus, "NOT_MOVING_FORWARD");
});

test("apply: missing or incomplete questionnaire gets a friendly 400 and saves nothing", async () => {
  const { app, created } = makeApp();
  const none = await post(app, base({ profile: undefined }));
  assert.equal(none.status, 400);
  assert.match(none.body.error, /^Please /);
  const noConsent = await post(app, base({ profile: { ...goodProfile(), backgroundConsent: false } }));
  assert.equal(noConsent.status, 400);
  assert.match(noConsent.body.error, /background check/);
  assert.equal(created.length, 0);
});

test("apply: duplicate email gets a warm 409 and the honeypot is still enforced", async () => {
  const { app, created } = makeApp([{ email: "test.person@example.invalid" }]);
  const dup = await post(app, base());
  assert.equal(dup.status, 409);
  assert.match(dup.body.error, /already have an application/);
  const bot = await post(app, base({ website: "http://spam.invalid" }));
  assert.equal(bot.status, 400);
  assert.equal(created.length, 0);
});

// ---------- wording ----------

const BANNED = [/\bfree\b/i, /\$0\b/, /free trial/i, /ORKD/i];
const NEGATIVE = [/\bcan't\b/i, /\bcannot\b/i, /\bwon't\b/i, /didn't meet/i, /not this time/i, /did not pass/i, /failed/i];

test("applicant-facing messages use positive language", () => {
  const env = {};
  const person = { name: "Test Person", email: "t@example.invalid", phone: "5550100", payTrack: "OWN_SUPPLIES", quizScore: 7, quizPassed: false, fitScore: 40, fitStatus: "NOT_MOVING_FORWARD", insurance: "WILL_GET", source: null };
  const messages = [
    applicationReceived(env, person),
    applicationReceived(env, { ...person, quizPassed: true, quizScore: 30 }),
    notSelected(env, person),
    welcomeNewHire(env, person, "token"),
  ];
  for (const m of messages) {
    for (const part of [m.subject, m.html, m.text]) {
      for (const re of [...BANNED, ...NEGATIVE]) assert.ok(!re.test(part), m.subject + " matches " + re);
    }
  }
  const alert = newApplicationAlert(env, { ...person, quizPassed: true, quizScore: 28, fitScore: 87, fitStatus: "TOP", insurance: "HAVE", source: "indeed" });
  assert.match(alert.html, /87\/100 \(Top match\)/);
  assert.match(alert.subject, /Top match/);
  assert.match(alert.html, /indeed/);
});

test("quiz seed and migration no longer contain the banned word", () => {
  assert.ok(!/\bfree\b/i.test(read("../prisma/seed-quiz.js")));
  for (const src of ["../src/quiz.js", "../src/hiring.js"]) {
    const text = read(src);
    assert.ok(!/ORKD/i.test(text));
    assert.ok(!/\bfree\b/i.test(text));
  }
});
