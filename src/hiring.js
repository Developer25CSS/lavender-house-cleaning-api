// Application questions and the match score (owner turned this on Dec 23, 2026).
// The score only sorts the list and starts a conversation. It never turns anyone down:
// the owner reads every application that passed the quiz and makes the decision.
// Colorado SB 26-189 (Jan 1, 2027): people are told about the score before they apply,
// and can ask how it was used, fix wrong facts and have a person review a decision.
// Pets, experience, weekends and hours are never scored.
export const AREAS = ["Pueblo", "Briargate", "The Broadmoor", "Black Forest", "Peyton", "Woodland Park", "Limon", "Durango", "Another Colorado town"];
export const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const TIMES = ["Mornings", "Afternoons", "Evenings"];
const ONE_OF = {
  schedule: [["Full-time", "Part-time", "Either"], "the hours you'd like"],
  transport: [["Yes", "By my start date"], "how you'll get to jobs"],
  start: [["Right away", "Within two weeks", "Later"], "when you could start"],
  pets: [["Comfortable with pets", "Some pets", "Homes without pets"], "homes with pets"],
};
const clean = (t, max) => String(t == null ? "" : t).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const pick = (v, allowed) => (Array.isArray(v) ? allowed.filter((a) => v.includes(a)) : []);

export function readProfile(raw) {
  if (!raw || typeof raw !== "object") return { error: "Please answer the short questions about your work." };
  const p = { areas: pick(raw.areas, AREAS), days: pick(raw.days, DAYS), times: pick(raw.times, TIMES) };
  if (!p.areas.length) return { error: "Please choose at least one area." };
  if (!p.days.length) return { error: "Please choose at least one day." };
  if (!p.times.length) return { error: "Please choose at least one time of day." };
  for (const [k, [allowed, what]] of Object.entries(ONE_OF)) {
    if (!allowed.includes(raw[k])) return { error: `Please answer the question about ${what}.` };
    p[k] = raw[k];
  }
  p.experience = clean(raw.experience, 500) || null;
  p.textOk = raw.textOk === true;
  p.source = String(raw.source || "").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 40) || null;
  return { profile: p };
}

// Out of 100: quiz 70, a way to get to jobs 10, days 10, start date 10.
export function matchScore(quizScore, quizTotal, p) {
  const parts = {
    quiz: Math.round((Math.max(0, Math.min(quizScore, quizTotal)) / (quizTotal || 30)) * 70),
    transport: p.transport === "Yes" ? 10 : 7,
    days: p.days.length >= 4 ? 10 : p.days.length >= 2 ? 7 : 4,
    start: { "Right away": 10, "Within two weeks": 8, Later: 5 }[p.start],
  };
  return { score: Object.values(parts).reduce((a, b) => a + b, 0), parts };
}

const TABLE = `CREATE TABLE IF NOT EXISTS "ApplicantProfile" ("applicantId" TEXT NOT NULL PRIMARY KEY, "profile" TEXT NOT NULL, "score" INTEGER NOT NULL, "parts" TEXT NOT NULL, "noticeShown" TEXT NOT NULL, "createdAt" TEXT NOT NULL)`;
let ready = null;
const table = (env) => (ready = ready || env.DB.prepare(TABLE).run().catch((e) => { ready = null; throw e; }));

export async function saveProfile(env, applicantId, p, m) {
  await table(env);
  await env.DB.prepare(`INSERT INTO "ApplicantProfile" (applicantId, profile, score, parts, noticeShown, createdAt) VALUES (?,?,?,?,?,?)`)
    .bind(applicantId, JSON.stringify(p), m.score, JSON.stringify(m.parts), "2026-12-23", new Date().toISOString()).run();
}
export async function profiles(env) {
  await table(env);
  const { results } = await env.DB.prepare(`SELECT * FROM "ApplicantProfile"`).all();
  return Object.fromEntries(results.map((r) => [r.applicantId, { ...JSON.parse(r.profile), score: r.score, parts: JSON.parse(r.parts) }]));
}
