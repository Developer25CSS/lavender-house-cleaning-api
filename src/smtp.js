// Sends one email through a mailbox over an encrypted connection (SMTP, port 465).
// Used with the IONOS mailboxes info@ and newhire@. No outside library.
import { connect } from "cloudflare:sockets";

const TIMEOUT_MS = 20000;
const enc = new TextEncoder();

export class SmtpError extends Error {
  constructor(reason, detail) { super(`${reason}: ${detail || ""}`); this.reason = reason; }
}

function b64(text) {
  const bytes = enc.encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(bin);
}
const wrap76 = (s) => s.replace(/.{1,76}/g, "$&\r\n");

// Header values can hold names typed by visitors: line breaks are removed so
// nobody can add headers or recipients of their own.
const oneLine = (s) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
function encodeHeader(value) {
  const v = oneLine(value);
  if (/^[\x20-\x7e]*$/.test(v)) return v;
  const words = []; let part = "";
  for (const ch of v) {
    if (enc.encode(part + ch).length > 42) { words.push(part); part = ""; }
    part += ch;
  }
  if (part) words.push(part);
  return words.map((w) => `=?UTF-8?B?${b64(w)}?=`).join("\r\n ");
}

// "Name <a@b.c>" or "a@b.c"
export function parseAddress(value) {
  const v = oneLine(value), m = /^(.*)<([^<>]+)>$/.exec(v);
  const email = (m ? m[2] : v).trim();
  if (!/^[^\s@<>(),;:"\\]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email) || !/^[\x21-\x7e]+$/.test(email)) throw new SmtpError("bad_address", "not a usable address");
  return { name: m ? m[1].trim().replace(/^"|"$/g, "") : "", email };
}
function formatAddress(a) {
  if (!a.name) return a.email;
  return /^[A-Za-z0-9 ]+$/.test(a.name) ? `${a.name} <${a.email}>` : /^[\x20-\x7e]+$/.test(a.name) ? `"${a.name.replace(/["\\]/g, "")}" <${a.email}>` : `${encodeHeader(a.name)} <${a.email}>`;
}

export function buildMessage({ from, to, replyTo, subject, html, text }) {
  const boundary = `lhc-${crypto.randomUUID()}`;
  const headers = [
    `From: ${formatAddress(from)}`,
    `To: ${to.email}`,
    replyTo ? `Reply-To: ${replyTo.email}` : "",
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${crypto.randomUUID()}@${from.email.split("@")[1]}>`,
    "MIME-Version: 1.0",
    "Auto-Submitted: auto-generated",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ].filter(Boolean);
  const part = (type, body) => `--${boundary}\r\nContent-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(b64(body || ""))}`;
  return `${headers.join("\r\n")}\r\n\r\n${part("text/plain", text)}${part("text/html", html)}--${boundary}--\r\n`;
}

export async function sendSmtp({ host, port, user, pass, from, to, replyTo, subject, html, text }) {
  const sender = parseAddress(from), rcpt = parseAddress(to);
  let reply = null;
  try { reply = replyTo ? parseAddress(replyTo) : null; } catch { /* a bad reply address never stops the email */ }
  const message = buildMessage({ from: sender, to: rcpt, replyTo: reply, subject, html, text });

  const socket = connect({ hostname: host, port: Number(port) }, { secureTransport: "on", allowHalfOpen: false });
  socket.closed.catch(() => {});
  const reader = socket.readable.getReader(), writer = socket.writable.getWriter(), dec = new TextDecoder();
  let buffer = "";

  // One full reply: "250-..." lines continue, "250 ..." ends it.
  async function read() {
    for (;;) {
      const m = /^(?:\d{3}-[^\n]*\n)*(\d{3})(?: [^\n]*)?\r?\n/.exec(buffer);
      if (m) { buffer = buffer.slice(m[0].length); return { code: Number(m[1]), text: m[0].trim() }; }
      const { value, done } = await reader.read();
      if (done) throw new SmtpError("closed", "mail server closed the connection");
      buffer += dec.decode(value, { stream: true });
      if (buffer.length > 65536) throw new SmtpError("bad_reply", "reply too long");
    }
  }
  // The label is what goes in logs. Never the command itself: it can hold the password.
  async function say(line, ok, label, reason) {
    if (line != null) await writer.write(enc.encode(`${line}\r\n`));
    const r = await read();
    if (!ok.includes(r.code)) throw new SmtpError(reason || "rejected", `${label} ${r.code}`);
  }
  async function talk() {
    await say(null, [220], "greeting");
    await say(`EHLO ${sender.email.split("@")[1]}`, [250], "hello");
    await say("AUTH LOGIN", [334], "login");
    await say(b64(user), [334], "login", "wrong_password");
    await say(b64(pass), [235], "login", "wrong_password");
    await say(`MAIL FROM:<${sender.email}>`, [250], "sender");
    await say(`RCPT TO:<${rcpt.email}>`, [250, 251], "recipient", "recipient_rejected");
    await say("DATA", [354], "data");
    // The body is base64 and headers never start with a dot, but double any to be exact.
    await say(`${message.replace(/^\./gm, "..")}.`, [250], "message");
    try { await writer.write(enc.encode("QUIT\r\n")); } catch { /* already sent */ }
  }
  let timer;
  try {
    await Promise.race([talk(), new Promise((_, no) => { timer = setTimeout(() => no(new SmtpError("timeout", "mail server took too long")), TIMEOUT_MS); })]);
  } finally {
    clearTimeout(timer);
    try { await socket.close(); } catch { /* already closed */ }
  }
}
