// Stripe Identity: checks a government ID against a selfie. Shared by clients and contractors.
// Secret: STRIPE_IDENTITY_KEY, a restricted Stripe key with Identity write access only.
export async function stripe(env, method, path, params) {
  const res = await fetch((env.STRIPE_API_BASE || "https://api.stripe.com") + "/v1/identity/verification_sessions" + path, {
    method,
    headers: { Authorization: `Bearer ${env.STRIPE_IDENTITY_KEY}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: params ? new URLSearchParams(params).toString() : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { console.error("[stripe identity]", res.status, data.error && data.error.code); throw Object.assign(new Error("stripe"), { status: res.status, note: String((data.error && data.error.message) || "") }); }
  return data;
}
// Why Stripe said no, in one word. Never includes any part of the key.
const why = (e) => e.status === 401 ? "key" : /activat|application|enable|not set up|onboard|access to (stripe )?identity/i.test(e.note || "") ? "identity_off" : e.status === 403 ? "permission" : e.status ? "refused" : "network";
export const stripeProblem = why;
// "on" only after Stripe itself accepts the key. Creates nothing; asked at most every 2 minutes.
let last = null;
export async function identityStatus(env) {
  const key = String(env.STRIPE_IDENTITY_KEY || "");
  if (!key) return { state: "off" };
  if (last && last.at > Date.now() - 12e4) return last.r;
  let r;
  if (/^(rk|sk)_test_/.test(key) && !env.STRIPE_API_BASE) r = { state: "problem", reason: "test_key" };
  else try { await stripe(env, "GET", "?limit=1"); r = { state: "on" }; } catch (e) { r = { state: "problem", reason: why(e) }; }
  last = { at: Date.now(), r };
  return r;
}
export async function sha256(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
export function newToken() {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const nameParts = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z]+/).filter(Boolean);
// First and last name on the ID must both appear in the name given.
export function namesMatch(a, b) {
  const x = nameParts(a), y = nameParts(b);
  return x.length > 1 && y.length > 1 && x[0] === y[0] && x[x.length - 1] === y[y.length - 1];
}
