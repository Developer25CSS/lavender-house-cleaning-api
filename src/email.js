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
    : "We received your Lavender House Cleaning application";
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
<p>Thank you for your interest in cleaning with Lavender House Cleaning. We've received your application.</p>
<p>Your quiz score didn't meet our requirement this time, so we can't move your application forward right now. Our standards are high because our clients trust us with their homes.</p>
<p>We appreciate the time you took, and we wish you the very best.</p>`;
  const text = a.quizPassed
    ? `Hi ${firstName(a.name)}, thank you for applying to Lavender House Cleaning! You passed our quiz. Next: we review your application (1-2 business days), then call or text you from ${PHONE_DISPLAY} to set up a short phone interview. Pay track: ${trackLabel(a.payTrack)}.`
    : `Hi ${firstName(a.name)}, thank you for applying to Lavender House Cleaning. Your quiz score didn't meet our requirement this time, so we can't move forward right now. We appreciate your time.`;
  return { to: a.email, subject, html: layout(a.quizPassed ? "You passed — here's what's next" : "Thank you for applying", body), text };
}

export function newApplicationAlert(env, a) {
  const c = cfg(env);
  const subject = `New applicant: ${a.name} — quiz ${a.quizPassed ? "PASSED" : "failed"}`;
  const body = `<table cellpadding="6" style="border-collapse:collapse;font-size:15px;">
<tr><td><strong>Name</strong></td><td>${esc(a.name)}</td></tr>
<tr><td><strong>Email</strong></td><td>${esc(a.email)}</td></tr>
<tr><td><strong>Phone</strong></td><td><a href="tel:${esc(String(a.phone).replace(/[^\d+]/g, ""))}">${esc(a.phone)}</a></td></tr>
<tr><td><strong>Pay track</strong></td><td>${esc(trackLabel(a.payTrack))}</td></tr>
<tr><td><strong>Quiz</strong></td><td>${a.quizPassed ? "Passed" : "Did not pass"} (${a.quizScore}/30)</td></tr>
</table>
${button(`${c.site}/staff/dashboard.html`, "Open Staff Dashboard")}`;
  return {
    to: c.inbox,
    subject,
    html: layout("New cleaner application", body),
    text: `New applicant: ${a.name}, ${a.email}, ${a.phone}, ${trackLabel(a.payTrack)}, quiz ${a.quizPassed ? "passed" : "failed"} (${a.quizScore}/30). Dashboard: ${c.site}/staff/dashboard.html`,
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
<p>Thank you for applying to clean with Lavender House Cleaning and for the time you put into our application.</p>
<p>After careful review, we've decided not to move forward with your application at this time. We'll keep your information on file and may reach out if a better match opens up in your area.</p>
<p>We wish you all the best.</p>`;
  return {
    to: a.email,
    subject: "Your Lavender House Cleaning application",
    html: layout("Thank you for applying", body),
    text: `Hi ${firstName(a.name)}, thank you for applying to Lavender House Cleaning. After careful review we've decided not to move forward at this time. We'll keep your information on file. We wish you all the best.`,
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

// ---------- 1099 contractors ----------

export function contractorAlert(env, a) {
  const c = cfg(env);
  const body = `<p><strong>${esc(a.name)}</strong>${a.business ? ` (${esc(a.business)})` : ""} applied as a 1099 contractor and <strong>${a.passed ? "passed" : "did not pass"}</strong> the test.</p>
<p>${esc(a.phone)}<br>${esc(a.email)}</p>
${button(`${c.site}/staff/dashboard.html`, "Open Staff Dashboard")}`;
  return { to: c.inbox, replyTo: a.email, subject: `New contractor applicant: ${a.name} - test ${a.passed ? "PASSED" : "not passed"}`,
    html: layout("New contractor application", body, "Contractor alert from your website.", "Your website"),
    text: `New contractor applicant: ${a.name}, ${a.business || "no business name"}, ${a.phone}, ${a.email}. Test ${a.passed ? "passed" : "not passed"}.` };
}

export function contractorApproved(env, a, token) {
  const c = cfg(env);
  // The token sits after "#", so browsers never send it to a web server.
  const link = `${c.site}/contractor-agreement#${token}`;
  const body = `<p>Hi ${esc(firstName(a.name))},</p>
<p>You're approved for the next step in contracting with Lavender House Cleaning. Have your government ID ready, then open your private link to:</p>
<ol style="padding-left:20px;"><li>Verify your ID with Stripe</li><li>Read the Independent Contractor Agreement</li><li>Sign it and save your copy</li></ol>
${button(link, "Open My Private Link")}
<p>The link is only for you and works for 24 hours. If you need more time, or want your own lawyer to read the agreement first, reply and we'll send a new link.</p>`;
  return { to: a.email, subject: "Your next step with Lavender House Cleaning", html: layout("You're approved for the next step", body, "You're receiving this because you applied to contract with us."),
    text: `Hi ${firstName(a.name)}, you're approved for the next step. Verify your ID, then read and sign your agreement here (private, works for 24 hours): ${link}` };
}

function signedText(s) {
  return `${s.docText}\n\nSIGNED ELECTRONICALLY\n${s.partyType === "company" ? `Contractor: ${s.business}\nBy: ${s.signerName}, ${s.signerTitle}` : `Contractor: ${s.signerName}${s.business && s.business !== s.signerName ? `, doing business as ${s.business}` : ""}`}\nInitials on the Colorado notice: ${s.initials}\nSigned (UTC): ${s.signedAt}\n\nFor Lavender House Cleaning Inc: ${s.coName}, ${s.coTitle}\nSigned (UTC): ${s.coSignedAt}\n\nAgreement version: ${s.version}\nDocument fingerprint (SHA-256): ${s.docHash}`;
}

export function contractorComplete(env, a, s) {
  const text = signedText(s);
  return { to: a.email, subject: "Your signed agreement - Lavender House Cleaning",
    html: layout("Your signed agreement", `<p>Hi ${esc(firstName(a.name))}, both sides have now signed. Please keep this copy for your records.</p><pre style="white-space:pre-wrap;font-family:Arial,Helvetica,sans-serif;font-size:14px;">${esc(text)}</pre>`, "You're receiving this because you signed an agreement with us."), text };
}

export function contractorSignedAlert(env, a, s) {
  const c = cfg(env);
  const body = `<p><strong>${esc(a.name)}</strong> (${esc(s.business)}) signed the contractor agreement. Open your dashboard to read it and add your signature.</p>
${button(`${c.site}/staff/dashboard.html`, "Open Staff Dashboard")}`;
  return { to: c.inbox, replyTo: a.email, subject: `Your signature is needed: contractor agreement, ${a.name}`,
    html: layout("A contractor signed", body, "Contractor alert from your website.", "Your website"),
    text: `${a.name} (${s.business}) signed the contractor agreement. Add your signature in the dashboard: ${c.site}/staff/dashboard.html` };
}
