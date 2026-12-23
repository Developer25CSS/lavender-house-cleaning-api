// Staff dashboard: are the website's emails working? Owner only.
import { Hono } from "hono";
import { requireAuth, requireRole, requireActiveStaff } from "./middleware.js";
import { rateLimit } from "./security.js";
import { mailboxes, sendEmail, testMessage } from "./email.js";

const app = new Hono();
app.use("*", requireAuth, requireRole("ADMIN"), requireActiveStaff);

// Says only whether each password is saved, never what it is.
app.get("/", (c) => c.json({ mailboxes: mailboxes(c.env).map((m) => ({ id: m.id, address: m.address, ready: m.ready })) }));

// Sends a test from each mailbox to itself. It never goes to a client or applicant.
app.post("/test", rateLimit({ windowMs: 15 * 60 * 1000, max: 6, name: "email-test" }), async (c) => {
  const results = await Promise.all(mailboxes(c.env).map(async (m) => {
    const r = await sendEmail(c.env, testMessage(m));
    return { id: m.id, address: m.address, sent: r.sent, reason: r.reason || null };
  }));
  return c.json({ results });
});

export default app;
