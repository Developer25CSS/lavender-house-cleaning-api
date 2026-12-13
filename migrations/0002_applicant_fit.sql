-- Hiring questionnaire and fit score on Applicant.
-- Existing applicants keep NULL in the new columns; nothing is backfilled or changed.
--
-- SQLite has no "ADD COLUMN IF NOT EXISTS", so run this file ONCE per database.
-- Running it a second time stops at the first line with "duplicate column name",
-- which is harmless (nothing else changes).
--
-- Apply locally first:
--   npm run db:migrate:applicant-fit:local
-- Remote (production) only after the Founder & CEO approves, and BEFORE the API
-- code that uses these columns is deployed:
--   npm run db:migrate:applicant-fit:remote

ALTER TABLE "Applicant" ADD COLUMN "workAreas" TEXT;
ALTER TABLE "Applicant" ADD COLUMN "workAreaOther" TEXT;
ALTER TABLE "Applicant" ADD COLUMN "availDays" TEXT;
ALTER TABLE "Applicant" ADD COLUMN "availTimes" TEXT;
ALTER TABLE "Applicant" ADD COLUMN "schedule" TEXT;
ALTER TABLE "Applicant" ADD COLUMN "weekends" TEXT;
ALTER TABLE "Applicant" ADD COLUMN "transport" TEXT;
ALTER TABLE "Applicant" ADD COLUMN "startTiming" TEXT;
ALTER TABLE "Applicant" ADD COLUMN "experience" TEXT;
ALTER TABLE "Applicant" ADD COLUMN "pets" TEXT;
ALTER TABLE "Applicant" ADD COLUMN "ack1099" BOOLEAN;
ALTER TABLE "Applicant" ADD COLUMN "backgroundConsent" BOOLEAN;
ALTER TABLE "Applicant" ADD COLUMN "contactConsent" BOOLEAN;
ALTER TABLE "Applicant" ADD COLUMN "insurance" TEXT;
ALTER TABLE "Applicant" ADD COLUMN "source" TEXT;
ALTER TABLE "Applicant" ADD COLUMN "fitScore" INTEGER;
ALTER TABLE "Applicant" ADD COLUMN "fitStatus" TEXT;
ALTER TABLE "Applicant" ADD COLUMN "fitDetail" TEXT;
