-- Client and business reviews, moderated by the Founder & CEO.
-- Every submission starts as 'pending'. Only 'approved' reviews are ever shown publicly.
-- The email is private: it is never returned by the public endpoint.
-- Safe to run more than once (IF NOT EXISTS). Apply locally first:
--   npm run db:migrate:reviews:local
-- Remote (production) only after the Founder & CEO approves:
--   npm run db:migrate:reviews:remote

CREATE TABLE IF NOT EXISTS "reviews" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "town_or_company" TEXT,
    "client_type" TEXT NOT NULL CHECK ("client_type" IN ('home', 'business')),
    "rating" INTEGER NOT NULL CHECK ("rating" BETWEEN 1 AND 5),
    "body" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending' CHECK ("status" IN ('pending', 'approved', 'rejected')),
    "reject_reason" TEXT,
    "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    "moderated_at" TEXT
);

CREATE INDEX IF NOT EXISTS "reviews_status_created_idx" ON "reviews"("status", "created_at");
CREATE INDEX IF NOT EXISTS "reviews_email_created_idx" ON "reviews"("email", "created_at");

-- Moderation can change a review's status only. Nobody, including the admin routes,
-- can edit what the reviewer wrote.
CREATE TRIGGER IF NOT EXISTS "reviews_text_is_fixed"
BEFORE UPDATE OF "name", "town_or_company", "client_type", "rating", "body", "email", "created_at" ON "reviews"
BEGIN
    SELECT RAISE(ABORT, 'review text cannot be edited');
END;
