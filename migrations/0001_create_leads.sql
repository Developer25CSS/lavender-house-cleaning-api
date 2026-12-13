-- Lead intake: website inquiries and Danielle's reply drafts.
-- Safe to run more than once (IF NOT EXISTS). Apply locally first:
--   npm run db:migrate:leads:local
-- Remote (production) only after the Founder & CEO approves:
--   npm run db:migrate:leads:remote

CREATE TABLE IF NOT EXISTS "leads" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "town" TEXT,
    "zip" TEXT,
    "state" TEXT,
    "service" TEXT,
    "bedrooms" INTEGER,
    "bathrooms" REAL,
    "sqft" INTEGER,
    "addons" TEXT,
    "frequency" TEXT,
    "message" TEXT,
    "source" TEXT NOT NULL DEFAULT 'website',
    "area_status" TEXT NOT NULL CHECK ("area_status" IN ('core', 'colorado', 'outside', 'unknown')),
    -- CRM stages: new -> contacted -> estimate_sent -> booked -> completed -> repeat
    "status" TEXT NOT NULL DEFAULT 'new' CHECK ("status" IN ('new', 'contacted', 'estimate_sent', 'booked', 'completed', 'repeat')),
    "estimated_value" INTEGER,
    "needs_owner_approval" INTEGER NOT NULL DEFAULT 0,
    "approval_reasons" TEXT
);

CREATE TABLE IF NOT EXISTS "lead_reply_drafts" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "lead_id" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending_approval' CHECK ("status" IN ('pending_approval', 'approved', 'rejected')),
    "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    "approved_at" TEXT,
    "rejected_at" TEXT,
    CONSTRAINT "lead_reply_drafts_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads" ("id") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS "leads_email_created_idx" ON "leads"("email", "created_at");
CREATE INDEX IF NOT EXISTS "leads_created_idx" ON "leads"("created_at");
CREATE INDEX IF NOT EXISTS "leads_status_idx" ON "leads"("status");
CREATE INDEX IF NOT EXISTS "lead_reply_drafts_status_idx" ON "lead_reply_drafts"("status", "created_at");
CREATE INDEX IF NOT EXISTS "lead_reply_drafts_lead_idx" ON "lead_reply_drafts"("lead_id");
