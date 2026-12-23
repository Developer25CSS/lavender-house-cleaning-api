import { Hono } from "hono";
import { setCookie, deleteCookie } from "hono/cookie";
import bcrypt from "bcryptjs";
import { SignJWT, jwtVerify } from "jose";
import { getPrisma } from "./prisma.js";
import { sendEmail, sendLater, passwordReset } from "./email.js";
import { requireAuth, requireActiveStaff, secretKey, passwordFingerprint, JWT_OPTS } from "./middleware.js";
import { rateLimit, isEmail, okStr, cleanStr } from "./security.js";
import { contactProblem } from "./contact-check.js";

const app = new Hono();

function cookieOpts() {
  return {
    httpOnly: true,
    secure: true,
    // The site and API share lavenderhousecleaning.company, so "Lax" works
    // and blocks the cookie from being sent by other websites (CSRF).
    sameSite: "Lax",
    path: "/",
    maxAge: 30 * 24 * 60 * 60,
  };
}

// The mobile app can't use the HTTP-only cookie, so when it identifies itself
// with "X-Client: app" the session token is also returned in the JSON body.
function withAppToken(c, body, token) {
  return c.req.header("X-Client") === "app" ? { ...body, token } : body;
}

async function signToken(env, user) {
  return new SignJWT({ id: user.id, email: user.email, name: user.name, role: user.role, sv: await passwordFingerprint(user.passwordHash) })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("30d")
    .sign(secretKey(env));
}

// Used by the applicant-hiring flow to hand a new hire a one-time link to set
// their own password, instead of the owner needing to run seed-staff per hire.
// "pv" fingerprints the password hash at issue time, so the link stops
// working the moment the password is set: each invite link is single-use.
export async function signInviteToken(env, userId, passwordHash, lasts = "7d") {
  return new SignJWT({ id: userId, purpose: "invite", pv: await passwordFingerprint(passwordHash) })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(lasts)
    .sign(secretKey(env));
}

// Slow down password guessing and account spam from any one address.
const loginLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 10 });
const signupLimit = rateLimit({ windowMs: 60 * 60 * 1000, max: 5 });
const passwordLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 10 });

function passwordProblem(password) {
  if (typeof password !== "string" || password.length < 8) return "Password must be at least 8 characters";
  if (password.length > 72) return "Password must be 72 characters or fewer";
  return null;
}

app.post("/signup", signupLimit, async (c) => {
  const { email, password, name, phone } = await c.req.json();
  if (!email || !password || !name) {
    return c.json({ error: "Name, email and password are required" }, 400);
  }
  if (!isEmail(email) || !okStr(name, 120, true) || !okStr(phone, 40)) {
    return c.json({ error: "Please check your name, email and phone" }, 400);
  }
  const bad = await contactProblem(c.env, { phone, email }, { phoneRequired: false });
  if (bad) return c.json(bad, 422);
  const pwErr = passwordProblem(password);
  if (pwErr) return c.json({ error: pwErr }, 400);

  const prisma = getPrisma(c.env);
  const existing = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
  if (existing) return c.json({ error: "An account with that email already exists" }, 409);

  const passwordHash = await bcrypt.hash(password, 10);
  const user = await prisma.user.create({
    data: { email: email.toLowerCase(), passwordHash, name: cleanStr(name), phone: cleanStr(phone) },
  });

  const token = await signToken(c.env, user);
  setCookie(c, "token", token, cookieOpts());
  return c.json(withAppToken(c, { id: user.id, email: user.email, name: user.name, role: user.role }, token), 201);
});

app.post("/login", loginLimit, async (c) => {
  const { email, password } = await c.req.json();
  if (!email || !password) return c.json({ error: "Email and password are required" }, 400);
  if (typeof email !== "string" || typeof password !== "string" || email.length > 254 || password.length > 72) {
    return c.json({ error: "Invalid email or password" }, 401);
  }

  const prisma = getPrisma(c.env);
  const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    return c.json({ error: "Invalid email or password" }, 401);
  }

  const token = await signToken(c.env, user);
  setCookie(c, "token", token, cookieOpts());
  return c.json(withAppToken(c, { id: user.id, email: user.email, name: user.name, role: user.role }, token));
});

app.post("/logout", (c) => {
  deleteCookie(c, "token", { path: "/" });
  return c.body(null, 204);
});

app.get("/me", requireAuth, requireActiveStaff, (c) => {
  // requireActiveStaff replaces the context user with the full DB record
  // (needed elsewhere for authorization checks) — never return that
  // directly, it includes passwordHash. Whitelist what the client gets.
  const user = c.get("user");
  return c.json({ id: user.id, email: user.email, name: user.name, role: user.role });
});

// Emails a one-time link to choose a new password. The answer is always the same,
// so nobody can use it to find out who has an account.
const forgotLimit = rateLimit({ windowMs: 60 * 60 * 1000, max: 8 });
const asked = new Map(); // email -> times, so one inbox can't be flooded
app.post("/forgot", forgotLimit, async (c) => {
  const { email } = await c.req.json();
  if (!isEmail(email)) return c.json({ error: "Please enter a valid email" }, 400);
  const to = email.trim().toLowerCase(), hour = Date.now() - 36e5;
  const times = (asked.get(to) || []).filter((t) => t > hour);
  if (times.length < 3) {
    if (asked.size > 5000) asked.clear();
    asked.set(to, [...times, Date.now()]);
    sendLater(c, (async () => {
      const user = await getPrisma(c.env).user.findUnique({ where: { email: to } });
      if (!user || user.employmentStatus === "TERMINATED") return;
      await sendEmail(c.env, passwordReset(c.env, user, await signInviteToken(c.env, user.id, user.passwordHash, "1h")));
    })().catch((e) => console.error("[password reset]", e && e.name)));
  }
  return c.json({ ok: true });
});

// Consumes an invite token (issued when staff marks an applicant HIRED) so a
// new hire can set their own real password on the placeholder account.
app.post("/set-password", passwordLimit, async (c) => {
  const { token, password } = await c.req.json();
  if (!token || !password || typeof token !== "string") return c.json({ error: "Token and password are required" }, 400);
  const pwErr = passwordProblem(password);
  if (pwErr) return c.json({ error: pwErr }, 400);

  let payload;
  try {
    ({ payload } = await jwtVerify(token, secretKey(c.env), JWT_OPTS));
  } catch {
    return c.json({ error: "This link is invalid or has expired. Please ask us for a new one." }, 400);
  }
  if (payload.purpose !== "invite" || !payload.pv) return c.json({ error: "This link is invalid or has expired. Please ask us for a new one." }, 400);

  const prisma = getPrisma(c.env);
  const user = await prisma.user.findUnique({ where: { id: payload.id } });
  // A used link no longer matches the (changed) password hash.
  if (!user || payload.pv !== (await passwordFingerprint(user.passwordHash))) {
    return c.json({ error: "This link has already been used or has expired. Please ask us for a new one." }, 400);
  }
  if (user.employmentStatus === "TERMINATED") return c.json({ error: "Account no longer active" }, 403);

  const passwordHash = await bcrypt.hash(password, 10);
  const updated = await prisma.user.update({ where: { id: user.id }, data: { passwordHash } });

  const session = await signToken(c.env, updated);
  setCookie(c, "token", session, cookieOpts());
  return c.json(withAppToken(c, { id: updated.id, email: updated.email, name: updated.name, role: updated.role }, session));
});

export default app;
