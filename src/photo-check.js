// Looks at each after photo and compares it with the type of cleaning the client bought.
// It is a second pair of eyes for the cleaner before the photos go out. It never blocks a
// visit, never decides anything about a client, and is never used to rate or discipline a cleaner.
// Runs on Cloudflare Workers AI (the AI binding in wrangler.toml), so photos go to no other company.
const MODEL = "@cf/moondream/moondream3.1-9B-A2B";

// What each level includes. Keep in step with services.html and assets/packet.js on the website.
const ROOMS = {
  kitchen: ["Counters and backsplash clean", "Sink scrubbed", "Outside of the appliances and cabinet fronts clean", "Floor clean, trash emptied"],
  bathroom: ["Sink, tub, shower and tiles clean", "Toilet clean", "Mirror and fixtures shined", "Floor clean, trash emptied"],
  bedroom: ["Bed made", "Surfaces dusted", "Floor vacuumed, trash emptied"],
  other: ["Surfaces dusted", "Floor vacuumed or mopped", "Room straightened"],
};
const DEEP = {
  kitchen: ["Baseboards wiped", "Buildup removed", "Wall marks spot-cleaned", "Behind and under the refrigerator, where it slides out safely"],
  bathroom: ["Baseboards wiped", "Grout and hard-water buildup scrubbed", "Behind the toilet clean"],
  bedroom: ["Baseboards wiped", "Wall marks spot-cleaned", "Under the bed clean"],
  other: ["Baseboards wiped", "Wall marks spot-cleaned", "Behind and under furniture you can move safely", "Behind the washer and dryer, where they slide out safely"],
};
const LEVELS = {
  basic: ["Basic Cleaning", "This was a regular upkeep cleaning. Ignore old stains, worn grout, scuffed walls and baseboard detail."],
  standard: ["Detailed Standard Cleaning", "This was a detailed standard cleaning. Ignore permanent stains and wear."],
  deep: ["Deep Cleaning", "This was a deep cleaning. Baseboards, corners, grout and hidden areas should be clean too. Ignore permanent stains and wear."],
  move: ["Move In / Move Out Cleaning", "This was a deep cleaning of an empty home. Baseboards, corners, grout and hidden areas should be clean too. Ignore permanent stains and wear."],
  airbnb: ["AirBnB Turnover", "This was a guest-ready turnover. Beds should be made and the room set up neatly. Ignore permanent stains and wear."],
};
export function levelOf(service) {
  const s = String(service || "").toLowerCase();
  return /deep/.test(s) ? "deep" : /move/.test(s) ? "move" : /airbnb|turnover/.test(s) ? "airbnb" : /standard|detailed|recurring|luxury/.test(s) ? "standard" : "basic";
}
const roomType = (room) => /kitchen|pantry/i.test(room) ? "kitchen" : /bath|powder|toilet/i.test(room) ? "bathroom" : /bed|nursery|guest/i.test(room) ? "bedroom" : "other";
export function shotList(service, room) {
  const k = levelOf(service), t = roomType(room);
  return k === "deep" || k === "move" ? ROOMS[t].concat(DEEP[t]) : ROOMS[t];
}
export const levelName = (service) => LEVELS[levelOf(service)][0];

// { ok: true|false|null, note }. null means the checker was off or could not answer.
export async function checkPhoto(env, { service, room, data }) {
  if (!env.AI) return { ok: null, note: null };
  const question = `This photo shows a room (${room.replace(/[^\p{L}\p{N} ]/gu, "")}) right after a professional house cleaning. ${LEVELS[levelOf(service)][1]} `
    + "Is there something a cleaner clearly missed, such as dirt, crumbs, spills, dust, trash or dirty dishes? "
    + "If the room looks clean, answer only the word CLEAR. If the photo is too dark or blurry to judge, or a person is in it, answer RETAKE and why. "
    + "Otherwise name what was missed and where, in one short sentence.";
  try {
    const slow = new Promise((_, no) => setTimeout(() => no(new Error("slow")), 12000));
    const r = await Promise.race([env.AI.run(MODEL, { task: "query", image: `data:image/jpeg;base64,${data}`, question, reasoning: false, temperature: 0, max_tokens: 90 }), slow]);
    const a = String((r && r.answer) || "").replace(/\s+/g, " ").trim().slice(0, 200);
    if (!a) return { ok: null, note: null };
    if (/^\W*clear\b/i.test(a)) return { ok: true, note: null };
    return { ok: false, note: a.replace(/^\W*retake\b[\s:.,-]*/i, "Retake this photo. ").trim() };
  } catch (e) { console.error("[photo check]", e && e.message); return { ok: null, note: null }; }
}
