// Outgoing email for bookings, hiring and contractors.
//
// Sends through the two IONOS mailboxes (src/smtp.js). A mailbox whose password
// is not saved yet skips its emails and logs it, so nothing else breaks.
//
// Config (wrangler.toml [vars]; the owner types secrets in Cloudflare herself):
//   INFO_MAIL_PASSWORD     secret: password of info@    (bookings)
//   NEWHIRE_MAIL_PASSWORD  secret: password of newhire@ (hiring, contractors)
//   SMTP_HOST, SMTP_PORT   mail server, encrypted port 465
//   HIRING_FROM, HIRING_INBOX, BOOKINGS_FROM, BOOKINGS_INBOX, SITE_URL
import { sendSmtp, parseAddress } from "./smtp.js";

const BRAND = "#8450b0";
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
  const n = String(name || "").trim().split(/\s+/)[0].slice(0, 40);
  return /^[\p{L}\p{M}'\u2019-]+\.?$/u.test(n) ? n : "there";
}

function trackLabel(payTrack) {
  return payTrack === "OWN_SUPPLIES" ? "$30/hr (you bring supplies from our approved list)" : "$25/hr (we provide all supplies)";
}

// Simple, mobile-friendly HTML wrapper that renders well in Gmail/Outlook/iOS Mail.
function layout(title, bodyHtml, footer = "You're receiving this because you applied for a cleaner position.", signoff = "The Lavender House Cleaning Hiring Team") {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body style="margin:0;background:#f5eefb;font-family:Arial,Helvetica,sans-serif;color:#4a4260;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5eefb;padding:24px 12px;"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #4a4260;">
<tr><td style="background:${BRAND};padding:20px 24px;color:#fff;font-size:20px;font-weight:bold;">Lavender House Cleaning</td></tr>
<tr><td style="padding:24px;font-size:16px;line-height:1.55;">
<h1 style="font-size:22px;margin:0 0 16px;color:#4a4260;">${title}</h1>
${bodyHtml}
<p style="margin:24px 0 0;">Questions? Reply to this email or call/text <a href="${PHONE_TEL}" style="color:${BRAND};font-weight:bold;">${PHONE_DISPLAY}</a>.</p>
<p style="margin:16px 0 0;">&mdash; ${signoff}</p>
</td></tr>
<tr><td style="padding:14px 24px;background:#faf7fd;font-size:14px;color:#5a5272;">Lavender House Cleaning Inc &middot; ${footer}</td></tr>
</table></td></tr></table></body></html>`;
}

function button(href, label) {
  return `<p style="margin:20px 0;"><a href="${esc(href)}" style="display:inline-block;background:${BRAND};color:#fff;text-decoration:none;font-weight:bold;padding:14px 22px;">${esc(label)}</a></p>`;
}

export function mailboxes(env) {
  const c = cfg(env);
  return [
    { id: "bookings", from: c.bookingFrom, pass: env.INFO_MAIL_PASSWORD },
    { id: "hiring", from: c.from, pass: env.NEWHIRE_MAIL_PASSWORD },
  ].map((m) => ({ ...m, address: parseAddress(m.from).email, ready: !!m.pass }));
}

export async function sendEmail(env, { to, subject, html, text, replyTo, from }) {
  const c = cfg(env);
  const sender = from || c.from;
  try {
    const box = mailboxes(env).find((m) => m.address === parseAddress(sender).email);
    if (!box || !box.ready) {
      console.log(`[email skipped: no password saved for ${box ? box.address : "this sender"}]`);
      return { sent: false, reason: "not_configured" };
    }
    await sendSmtp({
      host: env.SMTP_HOST || "smtp.ionos.com", port: env.SMTP_PORT || 465,
      user: box.address, pass: box.pass, from: sender, to, replyTo: replyTo || box.address, subject, html, text,
    });
    return { sent: true };
  } catch (err) {
    // No names, addresses or passwords in the log.
    console.error(`[email failed] ${err && err.reason ? err.message : "network"}`);
    return { sent: false, reason: (err && err.reason) || "network" };
  }
}

export function testMessage(m) {
  return { from: m.from, to: m.address, subject: "Test from your website: this mailbox works",
    html: layout("This mailbox works", `<p>Your website just sent this through <strong>${esc(m.address)}</strong>. Automatic ${m.id === "hiring" ? "hiring" : "booking"} emails are on.</p>`, "Test sent from your staff dashboard.", "Your website"),
    text: `Your website just sent this through ${m.address}. Automatic emails are on.` };
}

// Text a visitor typed that goes into an email to someone else's address:
// short, and with no web links, so the form can't be used to send bad links.
function plain(v, max = 90) {
  const t = String(v == null ? "" : v).replace(/\b(?:https?:\/\/|www\.)\S+/gi, "").replace(/\b[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}(?:\/\S*)?/gi, "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}...` : t;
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
<p>The quiz is scored by computer. If you'd like a person to look at your result, or something in your application was wrong, reply to this email.</p>
<p>We appreciate the time you took, and we wish you the very best.</p>`;
  const text = a.quizPassed
    ? `Hi ${firstName(a.name)}, thank you for applying to Lavender House Cleaning! You passed our quiz. Next: we review your application (1-2 business days), then call or text you from ${PHONE_DISPLAY} to set up a short phone interview. Pay track: ${trackLabel(a.payTrack)}.`
    : `Hi ${firstName(a.name)}, thank you for applying to Lavender House Cleaning. Your quiz score didn't meet our requirement this time, so we can't move forward right now. We appreciate your time.`;
  return { to: a.email, subject, html: layout(a.quizPassed ? "You passed — here's what's next" : "Thank you for applying", body), text };
}

export function newApplicationAlert(env, a, p) {
  const c = cfg(env);
  const subject = `New applicant: ${a.name} — quiz ${a.quizPassed ? "PASSED" : "failed"}`;
  const body = `<table cellpadding="6" style="border-collapse:collapse;font-size:15px;">
<tr><td><strong>Name</strong></td><td>${esc(a.name)}</td></tr>
<tr><td><strong>Email</strong></td><td>${esc(a.email)}</td></tr>
<tr><td><strong>Phone</strong></td><td><a href="tel:${esc(String(a.phone).replace(/[^\d+]/g, ""))}">${esc(a.phone)}</a></td></tr>
<tr><td><strong>Pay track</strong></td><td>${esc(trackLabel(a.payTrack))}</td></tr>
<tr><td><strong>Quiz</strong></td><td>${a.quizPassed ? "Passed" : "Did not pass"} (${a.quizScore}/30)</td></tr>
${p ? [["Match score", `${p.score}/100. A guide only; you decide.`], ["Areas", p.areas.join(", ")], ["Days", p.days.join(", ")], ["Times", p.times.join(", ")], ["Hours", p.schedule], ["Start", p.start], ["Gets to jobs", p.transport]].map(([k, v]) => `<tr><td><strong>${k}</strong></td><td>${esc(v)}</td></tr>`).join("") : ""}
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
<li>Have your ID and work documents ready for your new-hire paperwork.</li>
</ul>
<p style="font-size:14px;color:#5a5272;">If the button doesn't work, copy this link into your browser:<br>${esc(link)}</p>`;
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
<p>A person made this decision. We also looked at your quiz score and a computer match score based on your quiz, days, start date and how you'd get to jobs. You can reply to ask how they were used, correct anything that is wrong, or have the decision reviewed again.</p>
<p>We wish you all the best.</p>`;
  return {
    to: a.email,
    subject: "Your Lavender House Cleaning application",
    html: layout("Thank you for applying", body),
    text: `Hi ${firstName(a.name)}, thank you for applying to Lavender House Cleaning. After careful review we've decided not to move forward at this time. We'll keep your information on file. A person made this decision, with your quiz and a computer match score as a guide. Reply to ask how they were used, correct anything wrong, or have it reviewed again. We wish you all the best.`,
  };
}

// ---------- Customer bookings ----------

export function bookingReceived(env, b, safety) {
  const c = cfg(env);
  const rows = [["Service", b.service], ["Home size", b.homeSize], ["Area", b.area], ["Extras", b.addons || "None"]].map(([k, v]) => [k, plain(v, 300)]);
  const pack = /^package/i.test(b.service || "");
  const phone = plain(b.phone, 25).replace(/[^\d+().\s-]/g, "");
  const known = safety && ["verified", "in_person"].includes(safety.idStatus);
  const link = safety && !known ? `${c.site}/verify#${safety.token}` : null;
  const idHtml = known ? "<p>Your ID check from a past visit still counts, so there is nothing to repeat.</p>" : link
    ? `<p><strong>One step first: your ID check.</strong> We confirm every client and every cleaner before a visit is approved, so everyone is safe. Have a government photo ID ready. It takes a few minutes.</p>
${button(link, "Verify My ID")}<p style="font-size:14px;color:#5a5272;">This private link is only for you and works for 14 days. You can also ask us to check your ID in person or on a video call.</p>` : "";
  const next = pack ? "confirm your dates and your package price" : "confirm your date, time and flat-rate price";
  const body = `<p>Hi ${esc(firstName(b.name))},</p>
<p>Thank you for choosing Lavender House Cleaning! We've received your cleaning request.</p>
<table cellpadding="6" style="border-collapse:collapse;font-size:15px;margin:8px 0 12px;">${rows.map(([k, v]) => `<tr><td><strong>${k}</strong></td><td>${esc(v)}</td></tr>`).join("")}</table>
${idHtml}<p><strong>${link ? "Then" : "What happens next"}:</strong> we'll call or text you at ${esc(phone)} to ${next}.</p>
${button(`${c.site}/packet`, "See My Cleaning Packet")}
<p>Your packet covers how to get ready, our room-by-room checklist and how we work together.</p>`;
  return {
    to: b.email, from: c.bookingFrom, replyTo: c.bookingInbox,
    subject: "We received your cleaning request — Lavender House Cleaning",
    html: layout("Request received", body, "You're receiving this because you requested a cleaning.", "The Lavender House Cleaning Team"),
    text: `Hi ${firstName(b.name)}, thank you for choosing Lavender House Cleaning! We received your request (${rows.slice(0, 3).map((r) => r[1]).join(", ")}). We'll call or text you at ${phone} to ${next}. ${link ? `First, verify your ID (private link, works for 14 days): ${link} ` : ""}How to get ready: ${c.site}/packet Questions: ${PHONE_DISPLAY}.`,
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

export function contractorLogin(env, u, token) {
  const c = cfg(env), link = `${c.site}/set-password#${encodeURIComponent(token)}`;
  const body = `<p>Hi ${esc(firstName(u.name))},</p>
<p>Your agreement is signed by both sides, so your contractor login is ready. Choose your password with the button below. The link works for 2 hours. If it runs out, reply to this email and we'll send a new one.</p>
${button(link, "Set My Password")}
<p><strong>What your login does</strong></p>
<ul style="padding-left:20px;"><li>Shows the visits you have agreed to, once they are approved</li><li>Gives you the door code for each visit</li><li>Lets you check in, check out and alert our office if you need help</li></ul>
<p>Visits appear after our office has your background check on file. Next time, log in at <a href="${c.site}/staff/login">${c.site.replace(/^https?:\/\//, "")}/staff/login</a> with ${esc(u.email)}.</p>
<p>Please keep your login to yourself. Anyone else who will enter a client's home needs to be cleared by our office first.</p>`;
  return { to: u.email, subject: "Your contractor login - Lavender House Cleaning",
    html: layout("Your login is ready", body, "You're receiving this because you signed an agreement with us."),
    text: `Hi ${firstName(u.name)}, your contractor login is ready. Set your password here (private, works for 2 hours): ${link}` };
}

export function contractorSignedAlert(env, a, s) {
  const c = cfg(env);
  const body = `<p><strong>${esc(a.name)}</strong> (${esc(s.business)}) signed the contractor agreement. Open your dashboard to read it and add your signature.</p>
${button(`${c.site}/staff/dashboard.html`, "Open Staff Dashboard")}`;
  return { to: c.inbox, replyTo: a.email, subject: `Your signature is needed: contractor agreement, ${a.name}`,
    html: layout("A contractor signed", body, "Contractor alert from your website.", "Your website"),
    text: `${a.name} (${s.business}) signed the contractor agreement. Add your signature in the dashboard: ${c.site}/staff/dashboard.html` };
}

// ---------- ID checks and crew safety ----------

const CLIENT_FOOT = "You're receiving this because you requested a cleaning.", TEAM = "The Lavender House Cleaning Team";

export function bookingApproved(env, b, s) {
  const c = cfg(env);
  const body = `<p>Hi ${esc(firstName(b.name))},</p>
<p>Your visit is approved. We'll call or text you with any changes to your date and time.</p>
<p><strong>Your door codes</strong></p>
<table cellpadding="8" style="border-collapse:collapse;font-size:16px;margin:0 0 12px;">
<tr><td>Your cleaner will say</td><td style="font-size:24px;font-weight:bold;letter-spacing:3px;">${esc(s.crewCode)}</td></tr>
<tr><td>You answer with</td><td style="font-size:24px;font-weight:bold;letter-spacing:3px;">${esc(s.clientCode)}</td></tr></table>
<p>Wait to hear your cleaner's code before you open the door or share yours. If it doesn't match, keep the door closed and call us.</p>
<p>Please don't forward this email or share your codes with anyone else.</p>
<p><strong>Keep your phone close on cleaning day.</strong> When we finish, we email you before and after photos of each room. You have 15 minutes to approve them or ask for a fix while your cleaner is still there. We don't come back after the visit, so please answer right away.</p>`;
  return { to: b.email, from: c.bookingFrom, replyTo: c.bookingInbox, subject: "Your cleaning is approved: your door codes",
    html: layout("Your visit is approved", body, CLIENT_FOOT, TEAM),
    text: `Hi ${firstName(b.name)}, your visit is approved. At the door your cleaner will say ${s.crewCode}. You answer with ${s.clientCode}. If the cleaner's code doesn't match, keep the door closed and call ${PHONE_DISPLAY}. Keep your phone close on cleaning day: when we finish, we email you before and after photos, and you have 15 minutes to approve them or ask for a fix.` };
}

// ---------- Room photos and client sign-off (src/visit-photos.js) ----------
export function photosReady(env, b, token, { reminder, minutes, second }) {
  const c = cfg(env), link = `${c.site}/signoff#${token}`, who = plain(b.cleaner, 40).split(" ")[0] || "Your cleaner";
  const rows = [["Service", b.service], ["Home size", b.homeSize], ["Extras", b.addons || "None"]].map(([k, v]) => [k, plain(v, 300)]);
  const body = `<p>Hi ${esc(firstName(b.name))},</p>
<p>${second ? `${esc(who)} made your fix and took new photos.` : `${esc(who)} finished your cleaning.`} Please look at the before and after photos, then approve them or tell us what to fix.</p>
<p><strong>${esc(who)} is waiting at your home. Please answer in the next ${minutes} minutes.</strong></p>
${button(link, "See My Photos")}
${visitRows(rows)}
<p>Fixes are made during this visit only, while your cleaner is there. If we don't hear from you in time, the visit closes and the photos become the record of the finished job.</p>
<p>This private link is only for you, so please don't forward it.</p>`;
  const subject = reminder ? `Reminder: ${minutes} minutes left to check your cleaning photos` : second ? "Your fix is done: please check the new photos" : "Your cleaning is done: please check your photos now";
  return { to: b.email, from: c.bookingFrom, replyTo: c.bookingInbox, subject,
    html: layout(reminder ? "Your cleaner is waiting" : "Your photos are ready", body, CLIENT_FOOT, TEAM),
    text: `Hi ${firstName(b.name)}, your cleaner is waiting. Please look at your photos in the next ${minutes} minutes, then approve them or ask for a fix (private link): ${link} If we don't hear from you in time, the photos become the record of the finished job.` };
}
const PHOTO_NEWS = {
  no_answer: ["No answer on the photos", "did not answer in time. The photos are saved as the record, and your cleaner is free to go."],
  open_issue: ["A visit closed with an open issue", "was still not happy after the fix. The visit is closed and your cleaner is free to go. Please call the client."],
};
export function photoAlert(env, b, what, note) {
  const c = cfg(env), [title, words] = PHOTO_NEWS[what], rows = [["Client", b.name], ["Client's phone", b.phone], ["Cleaner", b.cleaner], ["Area", b.area]];
  if (note && what !== "no_answer") rows.push(["What they said", note]);
  return { to: c.bookingInbox, from: c.bookingFrom, replyTo: b.email, subject: `${title}: ${b.name}`,
    html: layout(title, `<p><strong>${esc(b.name)}</strong> ${words}</p>${visitRows(rows)}${button(`${c.site}/staff/dashboard`, "Open Staff Dashboard")}`, "Visit alert from your website.", "Your website"),
    text: `${b.name} ${words} ${rows.map(([k, v]) => `${k}: ${v || "Not given"}`).join(". ")}` };
}

export function idCheckLink(env, b, token) {
  const c = cfg(env), link = `${c.site}/verify#${token}`;
  return { to: b.email, from: c.bookingFrom, replyTo: c.bookingInbox, subject: "Your private ID check link - Lavender House Cleaning",
    html: layout("Your ID check", `<p>Hi ${esc(firstName(b.name))},</p><p>We confirm every client and every cleaner before a visit is approved. Have a government photo ID ready, then open your private link.</p>${button(link, "Verify My ID")}<p>It works for 14 days. You can also ask us to check your ID in person or on a video call.</p>`, CLIENT_FOOT, TEAM),
    text: `Hi ${firstName(b.name)}, please verify your ID before your visit (private link, works for 14 days): ${link}` };
}

const ID_NEWS = { verified: ["ID verified", "passed the ID check. You can approve the visit."], review: ["Please review an ID name", "passed the ID check, but the name on the ID is different from the booking. Compare them, then decide."], asked: ["In-person ID check requested", "would like an in-person or video ID check. Please call or text to set it up."] };
export function idCheckAlert(env, s, what) {
  const c = cfg(env), [title, words] = ID_NEWS[what];
  return { to: c.bookingInbox, from: c.bookingFrom, subject: `${title}: ${s.name}`,
    html: layout(title, `<p><strong>${esc(s.name)}</strong> ${words}</p>${button(`${c.site}/staff/dashboard`, "Open Staff Dashboard")}`, "Safety alert from your website.", "Your website"),
    text: `${s.name} ${words} ${c.site}/staff/dashboard` };
}

const visitRows = (rows) => `<table cellpadding="6" style="border-collapse:collapse;font-size:16px;">${rows.map(([k, v]) => `<tr><td valign="top"><strong>${k}</strong></td><td>${esc(v || "Not given")}</td></tr>`).join("")}</table>`;
export function helpAlert(env, s, user) {
  const c = cfg(env), rows = [["Cleaner", user.name], ["Cleaner's phone", user.phone], ["Client", s.name], ["Client's phone", s.phone], ["Area", s.area]];
  return { to: c.bookingInbox, from: c.bookingFrom, subject: `URGENT: ${user.name} needs help at a visit`,
    html: layout("A cleaner needs help now", `<p><strong>Call the cleaner now.</strong> If you can't reach them, call 911 and give them the address in the booking.</p>${visitRows(rows)}${button(`${c.site}/staff/dashboard`, "Open the Visit")}`, "Safety alert from your website.", "Your website"),
    text: `URGENT. Call now. ${rows.map(([k, v]) => `${k}: ${v || "Not given"}`).join(". ")}` };
}
export function lateAlert(env, v, hours) {
  const c = cfg(env), rows = [["Cleaner", v.cleaner], ["Cleaner's phone", v.cleanerPhone], ["Client", v.name], ["Client's phone", v.phone], ["Area", v.area]];
  return { to: c.bookingInbox, from: c.bookingFrom, subject: `Check on ${v.cleaner || "your cleaner"}: no check-out yet`,
    html: layout("No check-out yet", `<p>It has been more than ${hours} hours since check-in. Please call the cleaner to make sure all is well.</p>${visitRows(rows)}${button(`${c.site}/staff/dashboard`, "Open the Visit")}`, "Safety alert from your website.", "Your website"),
    text: `No check-out after ${hours} hours. ${rows.map(([k, v2]) => `${k}: ${v2 || "Not given"}`).join(". ")}` };
}

// ---------- Questions, replies and reviews ----------

const ASKED = "You're receiving this because you contacted us.";
export function questionReceived(env, q) {
  const c = cfg(env);
  return { to: q.email, from: c.bookingFrom, replyTo: c.bookingInbox, subject: "We received your question - Lavender House Cleaning",
    html: layout("We received your question", `<p>Hi ${esc(firstName(q.name))},</p><p>Thank you for contacting Lavender House Cleaning. A person will read your question and reply soon.</p>${button(`${c.site}/estimate`, "See My Price")}`, ASKED, TEAM),
    text: `Hi ${firstName(q.name)}, thank you for contacting Lavender House Cleaning. A person will read your question and reply soon.` };
}
export function questionAlert(env, q) {
  const c = cfg(env), rows = [["Name", q.name], ["Email", q.email], ["Phone", q.phone], ["ZIP", q.zip], ["Question", q.message]];
  return { to: c.bookingInbox, from: c.bookingFrom, replyTo: q.email, subject: `New question from ${q.name}`,
    html: layout("New question", visitRows(rows) + button(`${c.site}/staff/dashboard`, "Open My Leads"), "Alert from your website.", "Your website"),
    text: rows.map(([k, v]) => `${k}: ${v || "Not given"}`).join("\n") };
}
export function reviewAlert(env, r) {
  const c = cfg(env);
  return { to: c.bookingInbox, from: c.bookingFrom, subject: `New ${r.rating}-star review to read`,
    html: layout("New review", visitRows([["Name", r.name], ["Stars", String(r.rating)], ["Review", r.body]]) + button(`${c.site}/staff/dashboard`, "Open Reviews"), "Alert from your website.", "Your website"),
    text: `${r.name}, ${r.rating} stars: ${r.body}` };
}
// The words the owner approved, with our own page links made tappable.
export function ownerReply(env, to, subject, body) {
  const c = cfg(env), link = new RegExp(`${c.site.replace(/[.]/g, "\\.")}[\\w/#?=&;.-]*[\\w/]`, "g");
  const html = esc(body).split(/\n{2,}/).map((p) => `<p>${p.replace(/\n/g, "<br>").replace(link, (u) => `<a href="${u}" style="color:${BRAND};font-weight:bold;">${u.replace("https://", "")}</a>`)}</p>`).join("");
  return { to: to.email, from: c.bookingFrom, replyTo: c.bookingInbox, subject: subject.replace(/\s+/g, " "), html: layout(esc(subject), html, ASKED, TEAM), text: body };
}
const usd = (n) => `$${Number(n).toLocaleString("en-US", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
// A starting point for the owner to read and change. Never sent on its own.
export function replyDraft(env, l) {
  const c = cfg(env), hi = `Hi ${firstName(l.name)},`;
  if (l.kind === "question") return { subject: "Your question to Lavender House Cleaning", body: `${hi}\n\nThank you for reaching out to Lavender House Cleaning!\n\n[Write your answer here]\n\nYou can see your price in a few minutes here: ${c.site}/estimate` };
  const far = /coming-soon area/i.test(l.area), near = /nearby area/i.test(l.area), known = ["verified", "in_person"].includes(l.idStatus), pack = /^package/i.test(l.service || "");
  const parts = [hi, "Thank you for choosing Lavender House Cleaning! " + (far ? "We're coming soon to your area, and we have your details." : near ? "We're growing near you, and we'd love to help." : "Great news, we serve your area.")];
  if (far) return { subject: "Thank you for contacting Lavender House Cleaning", body: parts.concat("You'll be among the first to hear when we open near you.").join("\n\n") };
  const has = l.totalPrice != null && l.totalPrice > 0;
  parts.push(`Here is what you asked for:\n${l.service}, ${l.homeSize}${l.addons ? `\nExtras: ${l.addons}` : ""}\n${has ? (pack ? `Package price: ${usd(l.totalPrice)}` : `Estimate: ${usd(l.totalPrice)}\nDeposit (50%): ${usd(l.totalPrice / 2)}\nDue after the cleaning: ${usd(l.totalPrice - l.totalPrice / 2)}`) : "Your price: [add the price]"}`);
  parts.push(known ? "Your ID check is done, thank you." : "One step first: please verify your ID with the private link in our first email. We check every client and every cleaner to keep everyone safe. You can also ask for an in-person or video check.");
  parts.push(`${known ? "Next" : "After that"}, we'll confirm your date and approve the visit. What days and times work best for you?`);
  return { subject: pack ? "Your cleaning package" : "Your cleaning estimate", body: parts.join("\n\n") };
}

export function passwordReset(env, u, token) {
  const c = cfg(env), link = `${c.site}/set-password#${encodeURIComponent(token)}`;
  return { to: u.email, from: c.bookingFrom, replyTo: c.bookingInbox, subject: "Choose a new password - Lavender House Cleaning",
    html: layout("Choose a new password", `<p>Hi ${esc(firstName(u.name))},</p><p>Someone asked for a new password for this email. If it was you, use the button below. The link works once, for 1 hour.</p>${button(link, "Choose a New Password")}<p>If it wasn't you, ignore this email and your password stays the same. Please don't forward it.</p>`, "You're receiving this because a password reset was requested for your account.", TEAM),
    text: `Choose a new password here (works once, for 1 hour): ${link} If you didn't ask for this, ignore this email.` };
}
