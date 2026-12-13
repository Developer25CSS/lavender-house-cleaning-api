// Hiring questionnaire rules: validation of the fit questions and the fit score.
// Pure functions (no database, no network) so they are easy to test.
//
// The quiz decides whether an applicant is eligible; the fit score ranks eligible
// applicants so the hiring team sees the strongest matches first. Applicant
// details stay in the private D1 database only.

// ---- Allowed answers (the website /apply page sends these exact values) ----
export const CORE_AREAS = [
  "Pueblo", // includes Pueblo West
  "Briargate",
  "The Broadmoor",
  "Black Forest",
  "Peyton",
  "Woodland Park",
  "Limon",
  "Durango",
];
export const OTHER_AREA = "Other nearby Colorado community";
export const DAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];
export const TIMES = ["MORNING", "AFTERNOON", "EVENING"];
export const SCHEDULES = ["FULL_TIME", "PART_TIME"];
export const WEEKENDS = ["YES", "SOMETIMES", "WEEKDAYS"];
export const TRANSPORT = ["YES", "BEFORE_START"];
export const START_TIMING = ["IMMEDIATELY", "WITHIN_WEEK", "WITHIN_TWO_WEEKS", "LATER"];
export const PETS = ["YES", "SOME", "PREFER_NONE"];
export const INSURANCE = ["HAVE", "WILL_GET"];

// Applicant fit tiers (kept separate from the hiring status PENDING / HIRED / REJECTED).
export const FIT_STATUSES = ["TOP", "REVIEW", "NOT_MOVING_FORWARD"];

// Thresholds out of 100. [NEEDS INFO] the Founder & CEO can tune these after the first applicants.
export const TOP_MIN = 80;
export const REVIEW_MIN = 55;

const MAX_EXPERIENCE = 500;
const MAX_OTHER_AREA = 60;
const MAX_SOURCE = 40;

function clean(text, max) {
  // eslint-disable-next-line no-control-regex
  return String(text == null ? "" : text).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

// Keeps the ?src= tag short and safe, for example "cl-pueblo" or "indeed".
export function cleanSource(value) {
  const s = String(value == null ? "" : value).toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, MAX_SOURCE);
  return s || null;
}

function pickList(value, allowed) {
  if (!Array.isArray(value)) return [];
  return allowed.filter((a) => value.includes(a)); // keeps the allowed order, drops duplicates and unknown values
}

function oneOf(value, allowed) {
  return allowed.includes(value) ? value : null;
}

// Returns { ok: true, value } or { ok: false, error } with a friendly, positive message.
export function validateProfile(raw) {
  const p = raw && typeof raw === "object" ? raw : null;
  if (!p) return { ok: false, error: "Please answer the quick questions about your availability and experience." };

  const areas = pickList(p.workAreas, [...CORE_AREAS, OTHER_AREA]);
  if (!areas.length) return { ok: false, error: "Please choose at least one area you'd like to work in." };

  const days = pickList(p.availDays, DAYS);
  if (!days.length) return { ok: false, error: "Please choose at least one day you're available." };

  const times = pickList(p.availTimes, TIMES);
  if (!times.length) return { ok: false, error: "Please choose at least one time of day that suits you." };

  const checks = [
    ["schedule", SCHEDULES, "whether you're looking for full-time or part-time hours"],
    ["weekends", WEEKENDS, "your weekend availability"],
    ["transport", TRANSPORT, "your transportation"],
    ["startTiming", START_TIMING, "when you'd like to start"],
    ["pets", PETS, "your comfort with pets"],
    ["insurance", INSURANCE, "your liability insurance"],
  ];
  const picked = {};
  for (const [key, allowed, label] of checks) {
    const v = oneOf(p[key], allowed);
    if (!v) return { ok: false, error: "Please answer the question about " + label + "." };
    picked[key] = v;
  }

  if (p.ack1099 !== true) return { ok: false, error: "Please confirm you've read the 1099 contractor terms ($25/hr with company supplies, $30/hr with your own)." };
  if (p.backgroundConsent !== true) return { ok: false, error: "Please confirm you're happy to complete the background check, which Lavender House Cleaning covers." };
  if (p.contactConsent !== true) return { ok: false, error: "Please confirm we may contact you about your application." };

  return {
    ok: true,
    value: {
      workAreas: areas,
      workAreaOther: areas.includes(OTHER_AREA) ? clean(p.workAreaOther, MAX_OTHER_AREA) || null : null,
      availDays: days,
      availTimes: times,
      ...picked,
      experience: clean(p.experience, MAX_EXPERIENCE) || null,
      ack1099: true,
      backgroundConsent: true,
      contactConsent: true,
      source: cleanSource(p.source),
    },
  };
}

// Fit score out of 100:
//   quiz 50 + transport 15 + area 10 + start date 10 + availability 10 + insurance 5
// Applicants who did not pass the quiz are kept on file as NOT_MOVING_FORWARD.
export function computeFit({ quizScore, quizTotal, quizPassed, profile }) {
  const total = quizTotal > 0 ? quizTotal : 30;
  const quiz = Math.round((Math.max(0, Math.min(quizScore, total)) / total) * 50);
  const transport = profile.transport === "YES" ? 15 : 7;
  const area = profile.workAreas.some((a) => CORE_AREAS.includes(a)) ? 10 : 5;
  const start = { IMMEDIATELY: 10, WITHIN_WEEK: 8, WITHIN_TWO_WEEKS: 5, LATER: 2 }[profile.startTiming] ?? 0;
  const days = profile.availDays.length;
  const availability =
    (days >= 5 ? 6 : days >= 3 ? 4 : 2) +
    (profile.schedule === "FULL_TIME" ? 2 : 0) +
    (profile.weekends === "YES" ? 2 : profile.weekends === "SOMETIMES" ? 1 : 0);
  const insurance = profile.insurance === "HAVE" ? 5 : 2;

  const parts = { quiz, transport, area, start, availability, insurance };
  const score = Object.values(parts).reduce((a, b) => a + b, 0);

  let status = "NOT_MOVING_FORWARD";
  if (quizPassed) status = score >= TOP_MIN ? "TOP" : score >= REVIEW_MIN ? "REVIEW" : "NOT_MOVING_FORWARD";
  return { score, status, parts };
}
