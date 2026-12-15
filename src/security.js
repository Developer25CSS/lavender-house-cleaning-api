// Shared security helpers: rate limiting and input checks.

// Per-IP rate limiter. Workers isolates are short-lived, so this stops a
// single rapid-fire client but is not a global limit; pair it with a
// Cloudflare rate-limiting rule on the zone for full coverage.
export function rateLimit({ windowMs, max, name }) {
  const hits = new Map(); // ip -> timestamps[]
  return async (c, next) => {
    const ip = c.req.header("CF-Connecting-IP") || "unknown";
    const now = Date.now();
    const recent = (hits.get(ip) || []).filter((t) => now - t < windowMs);
    if (recent.length >= max) {
      c.header("Retry-After", String(Math.ceil(windowMs / 1000)));
      return c.json({ error: "Too many attempts. Please wait a few minutes and try again." }, 429);
    }
    recent.push(now);
    hits.set(ip, recent);
    if (hits.size > 5000) hits.clear(); // keep memory bounded
    return next();
  };
}

const EMAIL_RE = /^[^\s@<>"']{1,64}@[^\s@<>"']{1,190}\.[A-Za-z]{2,24}$/;

export function isEmail(v) {
  return typeof v === "string" && v.length <= 254 && EMAIL_RE.test(v);
}

// Optional string: null/undefined allowed, otherwise must be a string within max length.
export function okStr(v, max, required = false) {
  if (v == null || v === "") return !required;
  return typeof v === "string" && v.trim().length > 0 && v.length <= max;
}

export function cleanStr(v) {
  return v == null || v === "" ? null : String(v).trim();
}
