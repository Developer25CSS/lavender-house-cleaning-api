// Outgoing email for hiring and new-hire communication.
//
// Sends through Resend (https://resend.com) when the RESEND_API_KEY secret is
// set on the Worker. Until then every send is skipped and logged, so nothing
// else in the app breaks while email is being set up.
//
// Config (wrangler.toml [vars], secrets via `wrangler secret put`):
//   RESEND_API_KEY  secret — Resend API key (domain must be verified in Resend)
//   HIRING_FROM     "Lavender House Cleaning Hiring <newhire@lavenderhousecleaning.company>"
//   HIRING_INBOX    where new-application alerts go (newhire@...)
//   SITE_URL        public site, used for links in emails

const BRAND = "#995ec9";
const PHONE_DISPLAY = "442.588.0028";
const PHONE_TEL = "tel:14425880028";

function cfg(env) {
  return {
    from: env.HIRING_FROM || "Lavender House Cleaning Hiring <newhire@lavenderhousecleaning.company>",
    inbox: env.HIRING_INBOX || "newhire@lavenderhousecleaning.company",
    bookingFrom: env.BOOKINGS_FROM || "Lavender House Cleaning <info@lavenderhousecleaning.company>",
    bookingInbox: env.BOOKINGS_INBOX || "info@lavenderhousecleaning.company",
    site: (env.SITE_URL || "https://www.lavenderhousecleaning.company").replace(/\/$/, ""),
  };
}

export function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (ch) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]
  ));
}

export function fitLabel(status) {
  return { TOP: "Top match", REVIEW: "Review", NOT_MOVING_FORWARD: "Keep on file" }[status] || "Not scored";
}

export function insuranceLabel(v) {
  return { HAVE: "Has own liability insurance", WILL_GET: "Will get it before the first job" }[v] || "Not asked";
}

function firstName(name) {
  return String(name || "").trim().split(/\s+/)[0] || "there";
}

function trackLabel(payTrack) {
  return payTrack === "OWN_SUPPLIES" ? "$30/hr (you bring supplies from our approved list)" : "$25/hr (we provide all supplies)";
}

// Simple, mobile-friendly HTML wrapper that renders well in Gmail/Outlook/iOS Mail.
function layout(title, bodyHtml, footer = "You're receiving this because you applied for a cleaner position.", signoff = "The Lavender House Cleaning Hiring Team") {
  return `<!DOCTYPE html><html><body style="margin:0;background:#f6f2fa;font-family:Arial,Helvetica,sans-serif;color:#2b2233;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f2fa;padding:24px 12px;"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:14px;overflow:hidden;">
<tr><td style="background:${BRAND};padding:20px 24px;color:#fff;font-size:20px;font-weight:bold;">Lavender House Cleaning</td></tr>
<tr><td style="padding:24px;font-size:16px;line-height:1.55;">
<h1 style="font-size:22px;margin:0 0 16px;color:#4a2a66;">${title}</h1>
${bodyHtml}
<p style="margin:24px 0 0;">Questions? Reply to this email or call/text <a href="${PHONE_TEL}" style="color:${BRAND};font-weight:bold;">${PHONE_DISPLAY}</a>.</p>
<p style="margin:16px 0 0;">&mdash; ${signoff}</p>
</td></tr>
<tr><td style="padding:14px 24px;background:#faf7fd;font-size:12px;color:#6b5c78;">Lavender House Cleaning Inc &middot; ${footer}</td></tr>
</table></td></tr></table></body></html>`;
}

function button(href, label) {
  return `<p style="margin:20px 0;"><a href="${esc(href)}" style="display:inline-block;background:${BRAND};color:#fff;text-decoration:none;font-weight:bold;padding:14px 22px;border-radius:10px;">${esc(label)}</a></p>`;
}

export async function sendEmail(env, { to, subject, html, text, replyTo, from }) {
  const c = cfg(env);
  if (!env.RESEND_API_KEY) {
    console.log(`[email skipped: RESEND_API_KEY not set] to=${to} subject=${subject}`);
    return { sent: false, reason: "not_configured" };
  }
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: from || c.from, to: [to], subject, html, text, reply_to: replyTo || c.inbox }),
    });
    if (!res.ok) {
      console.error(`[email failed] ${res.status} ${await res.text()}`);
      return { sent: false, reason: `provider_${res.status}` };
    }
    return { sent: true };
  } catch (err) {
    console.error("[email error]", err);
    return { sent: false, reason: "network" };
  }
}

// Run a send in the background so the visitor's request isn't slowed down.
export function sendLater(c, promise) {
  try { c.executionCtx.waitUntil(promise); } catch { /* non-Workers env (tests) */ }
  return promise;
}

// ---------- Templates ----------

export function applicationReceived(env, a) {
  const c = cfg(env);
  const name = esc(firstName(a.name));
  const subject = a.quizPassed
    ? "Application received — next steps with Lavender House Cleaning"
    : "Thank you for applying to Lavender House Cleaning";
  const body = a.quizPassed
    ? `<p>Hi ${name},</p>
<p>Thank you for applying to clean with Lavender House Cleaning! You <strong>passed</strong> our cleaning knowledge quiz.</p>
<p><strong>What happens next</strong></p>
<ol style="padding-left:20px;margin:0 0 12px;">
<li>Our hiring team reviews your application (usually within 1&ndash;2 business days).</li>
<li>We call or text you at the number you gave us to set up a short phone interview.</li>
<li>If it's a fit, you'll get a welcome email with a link to set up your cleaner account.</li>
</ol>
<p><strong>Pay track you chose:</strong> ${esc(trackLabel(a.payTrack))}</p>
<p>Please watch for a call or text from <strong>${PHONE_DISPLAY}</strong> and check your spam folder for emails from newhire@lavenderhousecleaning.company.</p>`
    : `<p>Hi ${name},</p>
<p>Thank you for your interest in cleaning with Lavender House Cleaning. We've received your application and saved it with us.</p>
<p>We'll reach out if an opening comes up that fits your answers. We appreciate the time you took, and we wish you every success.</p>`;
  const text = a.quizPassed
    ? `Hi ${firstName(a.name)}, thank you for applying to Lavender House Cleaning! You passed our quiz. Next: we review your application (1-2 business days), then call or text you from ${PHONE_DISPLAY} to set up a short phone interview. Pay track: ${trackLabel(a.payTrack)}.`
    : `Hi ${firstName(a.name)}, thank you for applying to Lavender House Cleaning. We've saved your application and will reach out if an opening comes up that fits your answers. We appreciate your time and wish you every success.`;
  return { to: a.email, subject, html: layout(a.quizPassed ? "You passed — here's what's next" : "Thank you for applying", body), text };
}

export function newApplicationAlert(env, a) {
  const c = cfg(env);
  const subject = `New applicant: ${a.name} — quiz ${a.quizPassed ? "passed" : "not passed"}${a.fitStatus ? " — " + fitLabel(a.fitStatus) : ""}`;
  const body = `<table cellpadding="6" style="border-collapse:collapse;font-size:15px;">
<tr><td><strong>Name</strong></td><td>${esc(a.name)}</td></tr>
<tr><td><strong>Email</strong></td><td>${esc(a.email)}</td></tr>
<tr><td><strong>Phone</strong></td><td><a href="tel:${esc(String(a.phone).replace(/[^\d+]/g, ""))}">${esc(a.phone)}</a></td></tr>
<tr><td><strong>Pay track</strong></td><td>${esc(trackLabel(a.payTrack))}</td></tr>
<tr><td><strong>Quiz</strong></td><td>${a.quizPassed ? "Passed" : "Not passed"} (${a.quizScore}/30)</td></tr>
<tr><td><strong>Fit</strong></td><td>${a.fitScore == null ? "n/a" : esc(a.fitScore) + "/100 (" + esc(fitLabel(a.fitStatus)) + ")"}</td></tr>
<tr><td><strong>Insurance</strong></td><td>${esc(insuranceLabel(a.insurance))}</td></tr>
<tr><td><strong>Source</strong></td><td>${esc(a.source || "direct")}</td></tr>
</table>
${button(`${c.site}/staff/dashboard.html`, "Open Staff Dashboard")}`;
  return {
    to: c.inbox,
    subject,
    html: layout("New cleaner application", body),
    text: `New applicant: ${a.name}, ${a.email}, ${a.phone}, ${trackLabel(a.payTrack)}, quiz ${a.quizPassed ? "passed" : "not passed"} (${a.quizScore}/30), fit ${a.fitScore == null ? "n/a" : a.fitScore + "/100"}. Dashboard: ${c.site}/staff/dashboard.html`,
    replyTo: a.email,
  };
}

export function welcomeNewHire(env, a, inviteToken) {
  const c = cfg(env);
  const link = `${c.site}/set-password.html?token=${encodeURIComponent(inviteToken)}`;
  const body = `<p>Hi ${esc(firstName(a.name))},</p>
<p><strong>Welcome to the Lavender House Cleaning team!</strong> We're excited to have you.</p>
<p><strong>Step 1 &mdash; Set up your cleaner account</strong><br>Tap the button below to create your password. This link works for 7 days.</p>
${button(link, "Set Up My Account")}
<p><strong>Step 2 &mdash; Getting started</strong></p>
<ul style="padding-left:20px;margin:0 0 12px;">
<li>Pay track: ${esc(trackLabel(a.payTrack))}, paid every Friday.</li>
<li>Watch for a call or text from ${PHONE_DISPLAY} to schedule your orientation and first cleaning.</li>
<li>Have your ID and the details you'll need for your 1099 paperwork ready.</li>
<li>Send us your liability insurance certificate naming Lavender House Cleaning as additional insured. If you're still arranging it, we'll walk you through it before your first job.</li>
</ul>
<p style="font-size:13px;color:#6b5c78;">If the button doesn't work, copy this link into your browser:<br>${esc(link)}</p>`;
  return {
    to: a.email,
    subject: "Welcome to Lavender House Cleaning — set up your account",
    html: layout("Welcome to the team!", body),
    text: `Welcome to Lavender House Cleaning, ${firstName(a.name)}! Set up your cleaner account (link valid 7 days): ${link}  Pay: ${trackLabel(a.payTrack)}, paid Fridays. We'll call or text from ${PHONE_DISPLAY} to schedule orientation.`,
  };
}

export function notSelected(env, a) {
  const body = `<p>Hi ${esc(firstName(a.name))},</p>
<p>Thank you for taking the time to apply to clean with Lavender House Cleaning and for sharing your experience with us.</p>
<p>For this opening, we have decided to move forward with other applicants. We'd be glad to keep your application on file and reach out when a role opens up that suits you.</p>
<p>We wish you every success.</p>`;
  return {
    to: a.email,
    subject: "Your Lavender House Cleaning application",
    html: layout("Thank you for applying", body),
    text: `Hi ${firstName(a.name)}, thank you for applying to Lavender House Cleaning. For this opening we have decided to move forward with other applicants. We'd be glad to keep your application on file and reach out when a role opens up that suits you. We wish you every success.`,
  };
}

// ---------- Customer bookings ----------

export function bookingReceived(env, b) {
  const c = cfg(env);
  const rows = [["Service", b.service], ["Home size", b.homeSize], ["Area", b.area], ["Add-ons", b.addons || "None"]];
  const body = `<p>Hi ${esc(firstName(b.name))},</p>
<p>Thank you for choosing Lavender House Cleaning! We've received your cleaning request.</p>
<table cellpadding="6" style="border-collapse:collapse;font-size:15px;margin:8px 0 12px;">${rows.map(([k, v]) => `<tr><td><strong>${k}</strong></td><td>${esc(v)}</td></tr>`).join("")}</table>
<p><strong>What happens next:</strong> we'll call or text you at ${esc(b.phone)} to confirm your date, time and flat-rate price. Nothing is charged until you confirm.</p>`;
  return {
    to: b.email, from: c.bookingFrom, replyTo: c.bookingInbox,
    subject: "We received your cleaning request — Lavender House Cleaning",
    html: layout("Request received", body, "You're receiving this because you requested a cleaning.", "The Lavender House Cleaning Team"),
    text: `Hi ${firstName(b.name)}, thank you for choosing Lavender House Cleaning! We received your request (${b.service}, ${b.homeSize}, ${b.area}). We'll call or text you at ${b.phone} to confirm your date, time and price. Questions: ${PHONE_DISPLAY}.`,
  };
}

export function newBookingAlert(env, b) {
  const c = cfg(env);
  const rows = [["Name", b.name], ["Phone", b.phone], ["Email", b.email], ["Service", b.service], ["Home size", b.homeSize], ["Area", b.area], ["Add-ons", b.addons || "None"], ["Notes", b.notes || "None"]];
  const body = `<table cellpadding="6" style="border-collapse:collapse;font-size:15px;">${rows.map(([k, v]) => `<tr><td valign="top"><strong>${k}</strong></td><td>${esc(v).replace(/\n/g, "<br>")}</td></tr>`).join("")}</table>
${button(`${c.site}/staff/dashboard.html`, "Open Staff Dashboard")}`;
  return {
    to: c.bookingInbox, from: c.bookingFrom, replyTo: b.email,
    subject: `New booking request: ${b.name} — ${b.service} (${b.area})`,
    html: layout("New cleaning request", body, "Booking alert from your website.", "Your website"),
    text: rows.map(([k, v]) => `${k}: ${v}`).join("\n"),
  };
}
