# Hiring questionnaire and fit score

The website page `/apply` collects the fit questions and the 30-question quiz, then posts everything to `POST /api/apply`. Applicant data lives only in the private D1 database.

## What is saved (Applicant table, migration 0002)
Work areas (towns), days and times available, full-time or part-time, weekends, reliable transportation, start timing, optional short experience note, comfort with pets, 1099 terms acknowledgement ($25/hr with company supplies, $30/hr with their own), background-check consent (Lavender House Cleaning covers it), contact consent, own liability insurance (have it, or will get it before the first job), the `?src=` tag from the ad link, the fit score, the fit tier and the points breakdown.

## Fit score (out of 100), `src/hiring.js`
| Part | Points |
|---|---|
| Quiz (score out of 30, scaled) | up to 50 |
| Transportation (yes 15, before start 7) | up to 15 |
| Work area (a core town 10, other nearby community 5) | up to 10 |
| Start timing (right away 10, within a week 8, within two weeks 5, later 2) | up to 10 |
| Availability (days 2 / 4 / 6, full-time +2, weekends +2 or +1) | up to 10 |
| Liability insurance (has it 5, will get it 2) | up to 5 |

Tiers (separate from the hiring status PENDING / HIRED / REJECTED), only for applicants who passed the quiz (24/30): `TOP` 80 and above, `REVIEW` 55 to 79, otherwise `NOT_MOVING_FORWARD` (kept on file). Applicants who did not pass the quiz are `NOT_MOVING_FORWARD`. The thresholds are [NEEDS INFO] until the Founder & CEO confirms them.

Applicants from before this change keep empty fit fields; nothing is backfilled.

## Go-live order (needs the Founder & CEO's OK)
1. Apply `migrations/0002_applicant_fit.sql` to D1 (once). Optionally apply `migrations/0003_quiz_wording.sql` (safe to repeat).
2. Merge and deploy this API change.
3. Merge the website change right after, so `/apply` sends the new questions.

## Tests
`npm run test:hiring` runs against an in-memory SQLite database and a fake database object. It never contacts Cloudflare and never saves a real application.
