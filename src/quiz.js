import { Hono } from "hono";
import { getPrisma } from "./prisma.js";
import { sendEmail, sendLater, applicationReceived, newApplicationAlert } from "./email.js";
import { validateProfile, computeFit } from "./hiring.js";

const PASS_THRESHOLD = 0.8; // 24/30

// Simple in-memory per-IP rate limit for the public apply endpoint.
// Fine at this app's scale — Workers isolates are short-lived, but the
// low-effort win here is stopping the same rapid-fire client, not building
// a distributed limiter.
const attempts = new Map(); // ip -> timestamps[]
const WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_WINDOW = 5;

function rateLimit(c, next) {
  const ip = c.req.header("CF-Connecting-IP") || "unknown";
  const now = Date.now();
  const recent = (attempts.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_PER_WINDOW) {
    return c.json({ error: "Lots of applications are coming in from this connection. Please try again in a few minutes; your answers are saved." }, 429);
  }
  recent.push(now);
  attempts.set(ip, recent);
  return next();
}

// getDb is injectable so tests can pass a fake database; production uses Prisma on D1.
export function createQuizRoutes(getDb = getPrisma) {
  const app = new Hono();

  app.get("/quiz", async (c) => {
    const prisma = getDb(c.env);
    const questions = await prisma.quizQuestion.findMany({
      orderBy: { order: "asc" },
      select: { id: true, text: true, choices: true, category: true },
    });
    return c.json(questions.map((q) => ({ ...q, choices: JSON.parse(q.choices) })));
  });

  app.post("/apply", rateLimit, async (c) => {
    const { name, email, phone, payTrack, answers, website, profile } = await c.req.json();

    // Honeypot: real applicants never fill in this hidden field.
    if (website) return c.json({ error: "Invalid submission" }, 400);

    if (!name || !email || !phone || !["OWN_SUPPLIES", "COMPANY_SUPPLIES"].includes(payTrack) || !Array.isArray(answers)) {
      return c.json({ error: "Please complete your name, email, phone, pay track and quiz answers." }, 400);
    }

    const checked = validateProfile(profile);
    if (!checked.ok) return c.json({ error: checked.error }, 400);

    const prisma = getDb(c.env);
    const existing = await prisma.applicant.findUnique({ where: { email: email.toLowerCase() } });
    if (existing) {
      return c.json({ error: "We already have an application from this email address, so you're all set. Our hiring team will be in touch, or call or text us to update your details." }, 409);
    }

    const questions = await prisma.quizQuestion.findMany({ orderBy: { order: "asc" } });
    if (answers.length !== questions.length) {
      return c.json({ error: "Please answer all " + questions.length + " quiz questions." }, 400);
    }

    let correct = 0;
    questions.forEach((q, i) => {
      if (answers[i] === q.correctIndex) correct += 1;
    });
    const quizScore = correct;
    const quizPassed = correct / questions.length >= PASS_THRESHOLD;

    const p = checked.value;
    const fit = computeFit({ quizScore, quizTotal: questions.length, quizPassed, profile: p });

    const created = await prisma.applicant.create({
      data: {
        name,
        email: email.toLowerCase(),
        phone,
        payTrack,
        answers: JSON.stringify(answers),
        quizScore,
        quizPassed,
        workAreas: JSON.stringify(p.workAreas),
        workAreaOther: p.workAreaOther,
        availDays: JSON.stringify(p.availDays),
        availTimes: JSON.stringify(p.availTimes),
        schedule: p.schedule,
        weekends: p.weekends,
        transport: p.transport,
        startTiming: p.startTiming,
        experience: p.experience,
        pets: p.pets,
        ack1099: p.ack1099,
        backgroundConsent: p.backgroundConsent,
        contactConsent: p.contactConsent,
        insurance: p.insurance,
        source: p.source,
        fitScore: fit.score,
        fitStatus: fit.status,
        fitDetail: JSON.stringify(fit.parts),
      },
    });

    // Confirmation to the applicant + alert to the hiring inbox, sent in the
    // background so a slow or unconfigured email provider never blocks applying.
    sendLater(c, Promise.all([
      sendEmail(c.env, applicationReceived(c.env, created)),
      sendEmail(c.env, newApplicationAlert(c.env, created)),
    ]));

    // Only pass/fail goes back to the client — returning the score turns this
    // into an oracle an applicant could use to extract the answer key by
    // flipping one answer at a time across repeated attempts.
    return c.json({ passed: quizPassed }, 201);
  });

  return app;
}

export default createQuizRoutes();
