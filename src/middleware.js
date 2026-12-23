import { getCookie } from "hono/cookie";
import { jwtVerify } from "jose";
import { getPrisma } from "./prisma.js";

export function secretKey(env) {
  return new TextEncoder().encode(env.JWT_SECRET);
}

// Only HS256 session tokens signed with our secret are accepted.
export const JWT_OPTS = { algorithms: ["HS256"] };

// Website sends the session in an HTTP-only cookie; the mobile app sends
// "Authorization: Bearer <token>". Either is accepted.
export function getToken(c) {
  const auth = c.req.header("Authorization") || "";
  if (auth.startsWith("Bearer ")) return auth.slice(7).trim();
  return getCookie(c, "token");
}

export async function requireAuth(c, next) {
  const token = getToken(c);
  if (!token) return c.json({ error: "Not logged in" }, 401);
  try {
    const { payload } = await jwtVerify(token, secretKey(c.env), JWT_OPTS);
    // Invite links are single-purpose tokens, never a login session.
    if (payload.purpose || !payload.id || !payload.role) throw new Error("not a session token");
    c.set("user", payload);
  } catch {
    return c.json({ error: "Invalid or expired session" }, 401);
  }
  await next();
}

export function requireRole(...roles) {
  return async (c, next) => {
    const user = c.get("user");
    if (!user || !roles.includes(user.role)) {
      return c.json({ error: "Not allowed" }, 403);
    }
    await next();
  };
}

// Short fingerprint of the saved password. Changing the password ends every older login and link.
export async function passwordFingerprint(hash) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(hash || "")));
  return Array.from(new Uint8Array(digest)).slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Re-checks the DB so a just-terminated cleaner's still-valid JWT cookie
// can't keep them logged in for up to 30 days after being fired.
export async function requireActiveStaff(c, next) {
  const prisma = getPrisma(c.env);
  const jwtUser = c.get("user");
  const user = await prisma.user.findUnique({ where: { id: jwtUser.id } });
  if (!user || user.employmentStatus === "TERMINATED") {
    return c.json({ error: "Account no longer active" }, 403);
  }
  if (jwtUser.sv !== (await passwordFingerprint(user.passwordHash))) return c.json({ error: "Please log in again" }, 401);
  c.set("user", user);
  await next();
}
