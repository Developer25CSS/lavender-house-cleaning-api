import { Hono } from "hono";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { bodyLimit } from "hono/body-limit";

import authRoutes from "./auth.js";
import bookingRoutes from "./bookings.js";
import quizRoutes from "./quiz.js";
import applicantRoutes from "./applicants.js";
import cleanerRoutes from "./cleaners.js";
import reviewRoutes from "./reviews.js";
import reportRoutes from "./reports.js";
import staffEmailRoutes from "./staff-email.js";
import { client as verifyRoutes, owner as safetyRoutes, crew as crewRoutes, safetySweep } from "./safety.js";
import { signoff as signoffRoutes, photoSweep, PHOTO_BODY_LIMIT } from "./visit-photos.js";
import { questions as questionRoutes, staff as leadRoutes, brief as briefRoutes } from "./leads.js";
import { pub as clientReviewRoutes, staff as staffReviewRoutes } from "./client-reviews.js";
import contactRoutes from "./contact-check.js";
import contractorRoutes, { staff as staffContractorRoutes } from "./contractors.js";

const app = new Hono();

// Only the live site may call the API with credentials. If CORS_ORIGIN is
// ever missing, fail closed (no cross-origin access) instead of allowing all.
app.use("*", async (c, next) => {
  const allowedOrigins = (c.env.CORS_ORIGIN || "").split(",").map((s) => s.trim()).filter(Boolean);
  return cors({
    origin: (origin) => (allowedOrigins.includes(origin) ? origin : null),
    credentials: true,
    allowMethods: ["GET", "POST", "PATCH", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization", "X-Client", "X-Contract-Token"],
    maxAge: 600,
  })(c, next);
});

app.use("*", secureHeaders({
  contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
  strictTransportSecurity: "max-age=31536000; includeSubDomains",
  xFrameOptions: "DENY",
  referrerPolicy: "no-referrer",
  crossOriginResourcePolicy: "same-site",
}));

// Reject oversized request bodies (protects against memory/abuse attacks).
// Only a cleaner's room photo may be bigger.
const tooBig = (c) => c.json({ error: "Request too large" }, 413);
const smallBody = bodyLimit({ maxSize: 100 * 1024, onError: tooBig }), photoBody = bodyLimit({ maxSize: PHOTO_BODY_LIMIT, onError: tooBig });
app.use("/api/*", (c, next) => (/^\/api\/(crew\/[^/]+\/photos|staff\/safety\/photo-test)$/.test(c.req.path) ? photoBody : smallBody)(c, next));

// Refuse to run with a missing or weak signing secret.
app.use("/api/*", async (c, next) => {
  if (!c.env.JWT_SECRET || c.env.JWT_SECRET.length < 32) {
    console.error("JWT_SECRET is missing or shorter than 32 characters");
    return c.json({ error: "Server error" }, 500);
  }
  await next();
});

app.get("/health", (c) => c.json({ ok: true }));
app.route("/api/auth", authRoutes);
app.route("/api/bookings", bookingRoutes);
app.route("/api", quizRoutes);
app.route("/api/staff/applicants", applicantRoutes);
app.route("/api/staff/cleaners", cleanerRoutes);
app.route("/api/reviews", reviewRoutes);
app.route("/api/staff/reports", reportRoutes);
app.route("/api/staff/email", staffEmailRoutes);
app.route("/api/check-contact", contactRoutes);
app.route("/api/questions", questionRoutes);
app.route("/api/staff/leads", leadRoutes);
app.route("/api/brief", briefRoutes);
app.route("/api/client-reviews", clientReviewRoutes);
app.route("/api/staff/client-reviews", staffReviewRoutes);
app.route("/api/verify", verifyRoutes);
app.route("/api/staff/safety", safetyRoutes);
app.route("/api/crew", crewRoutes);
app.route("/api/signoff", signoffRoutes);
app.route("/api/contractor", contractorRoutes);
app.route("/api/staff/contractors", staffContractorRoutes);

app.notFound((c) => c.json({ error: "Not found" }, 404));

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "Server error" }, 500);
});

export default {
  fetch: app.fetch,
  // Every 10 minutes: missed check-outs, erasing old ID checks at Stripe, photo reminders and old photos.
  scheduled(event, env, ctx) { ctx.waitUntil(safetySweep(env).catch((e) => console.error("[safety sweep]", e && e.message))); ctx.waitUntil(photoSweep(env).catch((e) => console.error("[photo sweep]", e && e.message))); },
};
