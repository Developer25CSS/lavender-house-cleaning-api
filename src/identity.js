// Stripe Identity: checks a government ID against a selfie. Shared by clients and contractors.
// Secret: STRIPE_IDENTITY_KEY, a restricted Stripe key with Identity write access only.
export async function stripe(env, method, path, params) {
  const res = await fetch((env.STRIPE_API_BASE || "https://api.stripe.com") + "/v1/identity/verification_sessions" + path, {
    method,
    headers: { Authorization: `Bearer ${env.STRIPE_IDENTITY_KEY}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: params ? new URLSearchParams(params).toString() : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { console.error("[stripe identity]", res.status, data.error && data.error.code); throw new Error("stripe"); }
  return data;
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
