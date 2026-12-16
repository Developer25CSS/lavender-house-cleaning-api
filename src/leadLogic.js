// Pure lead logic: service-area classification, estimates and Danielle's reply
// draft. No database or network access here, so it is easy to test.
//
// Sources: shared/company-facts.md and playbooks/lead-reply.md + estimate.md in
// the private AI Team repo; rates match assets/features-config.js on the site.
// Nothing here sends anything. Drafts are stored for the Founder & CEO to approve.

import { PHONE_DISPLAY } from "./email.js";

export const DEFAULT_STRIPE_DEPOSIT_URL = "https://buy.stripe.com/7sY9AM36s1qW5754YIaZi00";
export const PAY_PAGE_URL = "https://lavenderhousecleaning.company/payment";
export const BOOKINGS_EMAIL = "info@lavenderhousecleaning.company";

// ---------- Service area ----------

// Core ZIPs (inclusive ranges), same as zipRanges in assets/features-config.js.
const CORE_ZIP_RANGES = [[81001, 81008], [80920, 80920], [80906, 80906], [80908, 80908], [80831, 80831], [80863, 80863], [80866, 80866], [80828, 80828], [81301, 81303]];
// Any Colorado ZIP (nearbyRanges in features-config.js).
const COLORADO_ZIP_RANGE = [80001, 81658];
const CORE_TOWNS = ["pueblo", "pueblo west", "briargate", "broadmoor", "the broadmoor", "black forest", "peyton", "woodland park", "limon", "durango"];

export function classifyArea({ zip, town, state } = {}) {
  const st = String(state || "").trim().toLowerCase();
  if (st && st !== "co" && st !== "colorado") return "outside";
  const z = /^\d{5}$/.test(String(zip || "")) ? Number(zip) : null;
  if (z !== null) {
    if (CORE_ZIP_RANGES.some(([a, b]) => z >= a && z <= b)) return "core";
    if (z >= COLORADO_ZIP_RANGE[0] && z <= COLORADO_ZIP_RANGE[1]) return "colorado";
    return "outside";
  }
  if (zip) return "outside"; // a ZIP that is not 5 digits (for example a non-US postal code)
  if (CORE_TOWNS.includes(String(town || "").trim().toLowerCase())) return "core";
  if (st) return "colorado"; // state says Colorado, town not in the core list
  return "unknown"; // not enough to tell; the draft asks for town and ZIP
}

// ---------- Estimate ----------

export const SERVICES = {
  basic: "Basic Cleaning",
  standard: "Detailed Standard Cleaning",
  deep: "Deep Cleaning",
  move: "Move In / Move Out",
  airbnb: "AirBnB/VRBO Turnover",
  office: "Office / Commercial Cleaning",
  custom: "Custom request",
};

// Order: Studio/1 Bed, 2 Bed, 3 Bed, 4 Bed
const RATES = {
  basic: [150, 190, 230, 285],
  standard: [190, 230, 285, 335],
  deep: [275, 340, 420, 485],
  move: [305, 380, 450, 525],
  airbnb: [150, 180, 210, 210],
};

export const ADDONS = {
  oven: { name: "Oven deep clean", price: 40 },
  grout: { name: "Bathroom deep scrub (per bathroom)", price: 35 },
  fridge: { name: "Inside refrigerator", price: 35 },
  cab: { name: "Inside cabinets", price: 40 },
  dishes: { name: "Dishes washed", price: 25 },
  windows: { name: "Interior windows", price: 50 },
  laundry: { name: "Laundry (per load)", price: 25 },
  garage: { name: "Garage or patio sweep", price: 35 },
};

const OFFICE_BASE = 325; // up to 2,000 sq ft
const OFFICE_MAX_SQFT = 2000;

// Words in a free-text message that mean the request is custom or outside the
// price tables, so the Founder & CEO decides before a price goes out.
const CUSTOM_WORDS = /\b(luxury|mansion|estate|custom|strip\s*(and|&)?\s*wax|carpet extraction|mold|mould|biohazard|infestation|hoard)/i;

/**
 * @returns {{ total: number|null, base: number|null, addonsTotal: number, lines: string[],
 *             needsOwnerApproval: boolean, reasons: string[], missing: string[] }}
 */
export function estimate({ service, bedrooms, sqft, addons = [], luxury = false, message = "" }) {
  const reasons = [];
  const missing = [];
  let base = null;

  if (luxury) reasons.push("Luxury home: custom quote");
  if (CUSTOM_WORDS.test(message || "")) reasons.push("Custom or special request in message");

  if (service === "custom") {
    reasons.push("Custom request");
  } else if (service === "office") {
    if (sqft == null) missing.push("office size (square feet)");
    else if (sqft > OFFICE_MAX_SQFT) reasons.push("Office over 2,000 sq ft: custom quote");
    else base = OFFICE_BASE;
  } else if (RATES[service]) {
    if (bedrooms == null) missing.push("home size (bedrooms)");
    else if (bedrooms >= 5) reasons.push("5+ bedrooms: custom quote");
    else base = RATES[service][Math.max(0, Math.min(3, bedrooms - 1))];
  } else {
    missing.push("type of cleaning");
  }

  let addonsTotal = 0;
  for (const id of addons) {
    if (ADDONS[id]) addonsTotal += ADDONS[id].price;
    else reasons.push("Add-on not in the price tables");
  }

  const needsOwnerApproval = reasons.length > 0;
  const total = base != null && !needsOwnerApproval ? base + addonsTotal : null;
  return { total, base, addonsTotal, lines: addons.filter((id) => ADDONS[id]).map((id) => ADDONS[id].name), needsOwnerApproval, reasons: [...new Set(reasons)], missing };
}

// ---------- Draft reply ----------

export function safeFirstName(name) {
  const first = String(name || "").trim().split(/\s+/)[0] || "";
  const clean = first.replace(/[^\p{L}'’-]/gu, "").slice(0, 40);
  return clean || "there";
}

function money(n) {
  return Number.isInteger(n) ? "$" + n : "$" + n.toFixed(2);
}

const OPENERS = {
  core: "Great news, we serve your area!",
  colorado: "We're growing near you!",
  outside: "Coming soon to your area!",
};

/**
 * Builds Danielle's reply as plain text. Wording follows playbooks/lead-reply.md
 * and playbooks/estimate.md. Never sent from here.
 */
export function buildDraft({ lead, est, env = {} }) {
  const first = safeFirstName(lead.name);
  const deposit = env.STRIPE_DEPOSIT_URL || DEFAULT_STRIPE_DEPOSIT_URL;
  const contact = "You can also call or text us at " + PHONE_DISPLAY + ", or write to " + (env.BOOKINGS_INBOX || BOOKINGS_EMAIL) + ".";
  const sign = "Warm regards,\nLavender House Cleaning";
  const area = lead.areaStatus;
  let subject;
  let paras;

  if (area === "core" && est.total != null) {
    const total = est.total;
    const dep = total / 2;
    const isOffice = lead.service === "office";
    const size = isOffice ? lead.sqft + " sq ft" : lead.bedrooms <= 1 ? "Studio / 1 bedroom" : lead.bedrooms + " bedrooms";
    const items = [
      "- Service: " + SERVICES[lead.service],
      "- " + (isOffice ? "Office size: " : "Home size: ") + size,
      "- Add-ons: " + (est.lines.length ? est.lines.join(", ") : "None"),
      "- Estimate total: " + (isOffice ? "from " : "") + money(total),
      "- Deposit to book (50%): " + money(dep),
      "- Balance after the cleaning: " + money(total - dep),
    ].join("\n");
    subject = "Your Lavender House Cleaning estimate";
    paras = [
      "Hi " + first + ",",
      "Thank you for reaching out to Lavender House Cleaning! " + OPENERS.core,
      "Here is your estimate:\n\n" + items,
      (isOffice ? "" : "Our flat rates include supplies. ") + "Our team is bonded and insured, and we use organic, non-toxic products. To reserve your spot, pay your deposit securely through Stripe here: " + deposit,
      "If your home needs extra time, we'll always confirm the final price with you before we start.",
      "We'd also be glad to set you up with weekly or biweekly service. Just let us know if you'd like to hear more.",
      contact,
      sign,
    ];
  } else if (est.needsOwnerApproval) {
    subject = "Your Lavender House Cleaning request";
    paras = [
      "Hi " + first + ",",
      "Thank you for reaching out to Lavender House Cleaning! " + (OPENERS[area] || "") ,
      "Thank you for the details! We're preparing your custom quote and will send it to you shortly.",
      contact,
      sign,
    ];
  } else if (area === "core") {
    const need = est.missing.length ? est.missing.join(", ") : "home size, type of cleaning and preferred date";
    subject = "Thank you for contacting Lavender House Cleaning";
    paras = [
      "Hi " + first + ",",
      "Thank you for reaching out to Lavender House Cleaning! " + OPENERS.core,
      "To put together your estimate, could you share your " + need + "?",
      "We're bonded and insured, and we use organic, non-toxic products. " + contact,
      sign,
    ];
  } else if (area === "colorado") {
    subject = "Thank you for contacting Lavender House Cleaning";
    paras = [
      "Hi " + first + ",",
      "Thank you for reaching out to Lavender House Cleaning! " + OPENERS.colorado,
      "We have your details and will follow up to let you know how we can help and get you on the schedule. If you'd like, share your preferred timing and the type of cleaning you need.",
      contact,
      sign,
    ];
  } else if (area === "outside") {
    subject = "Thank you for thinking of Lavender House Cleaning";
    paras = [
      "Hi " + first + ",",
      "Thank you for thinking of Lavender House Cleaning! " + OPENERS.outside,
      "We have your details and you'll be among the first to hear from us. If you'd like, share the type of cleaning you're looking for.",
      contact,
      sign,
    ];
  } else {
    subject = "Thank you for contacting Lavender House Cleaning";
    paras = [
      "Hi " + first + ",",
      "Thank you for reaching out to Lavender House Cleaning!",
      "Please share your town and ZIP code and the type of cleaning you need, and we'll follow up right away to let you know how we can help.",
      contact,
      sign,
    ];
  }
  return { subject, body: paras.filter(Boolean).map((p) => p.trim()).join("\n\n") };
}

// Wording rules from the company facts. Returns a list of problems (empty = ok).
const BANNED = [/\bfree\b/i, /\$\s*0(\.00)?\b/, /\bno[- ]cost\b/i, /\bcomplimentary\b/i, /\bcan't\b/i, /\bcan’t\b/i, /\bwon't\b/i, /\bwon’t\b/i, /\bcannot\b/i, /\bunable\b/i];
export function lintDraft(text) {
  const problems = BANNED.filter((re) => re.test(text)).map((re) => "banned wording " + re);
  if (!/Lavender House Cleaning\s*$/.test(text.trim())) problems.push("not signed Lavender House Cleaning");
  if (/\bLavender House\b(?! Cleaning)/.test(text)) problems.push("short brand name");
  return problems;
}
