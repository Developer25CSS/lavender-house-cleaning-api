// Client ID checks and crew safety. New tables only; nothing existing is changed.
export const SAFETY_TABLES = [
  // Which cleaner logins belong to 1099 contractors, and the application each came from.
  `CREATE TABLE IF NOT EXISTS "ContractorLogin" ("userId" TEXT NOT NULL PRIMARY KEY, "applicationId" TEXT NOT NULL UNIQUE, "firstHash" TEXT NOT NULL, "createdAt" TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS "CrewCheck" ("userId" TEXT NOT NULL PRIMARY KEY, "checkedAt" TEXT NOT NULL, "checkedBy" TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS "VisitSafety" (
  "bookingId" TEXT NOT NULL PRIMARY KEY, "userId" TEXT, "tokenHash" TEXT, "tokenExpires" TEXT,
  "idStatus" TEXT NOT NULL DEFAULT 'none', "idName" TEXT, "idConsentAt" TEXT, "idCheckedAt" TEXT, "idCheckedBy" TEXT,
  "stripeSessionId" TEXT, "redactedAt" TEXT, "clientCode" TEXT, "crewCode" TEXT, "codeTries" INTEGER NOT NULL DEFAULT 0,
  "checkInAt" TEXT, "checkOutAt" TEXT, "lateAlertAt" TEXT, "helpAt" TEXT, "helpDoneAt" TEXT, "createdAt" TEXT NOT NULL
)`,
  // Room photos and client sign-off (src/visit-photos.js).
  `CREATE TABLE IF NOT EXISTS "VisitReview" (
  "bookingId" TEXT NOT NULL PRIMARY KEY, "state" TEXT NOT NULL, "seed" TEXT NOT NULL, "tokenHash" TEXT, "tokenExpires" TEXT,
  "sentAt" TEXT, "remindedAt" TEXT, "note" TEXT, "fixes" INTEGER NOT NULL DEFAULT 0, "fixAt" TEXT, "closedAt" TEXT, "createdAt" TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS "VisitPhoto" ("id" TEXT NOT NULL PRIMARY KEY, "bookingId" TEXT NOT NULL, "room" TEXT NOT NULL, "kind" TEXT NOT NULL, "data" TEXT NOT NULL, "takenAt" TEXT NOT NULL, "takenBy" TEXT NOT NULL, "checkOk" INTEGER, "checkNote" TEXT)`,
  `CREATE INDEX IF NOT EXISTS "VisitPhoto_booking_idx" ON "VisitPhoto"("bookingId", "takenAt")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "VisitReview_token_idx" ON "VisitReview"("tokenHash")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "VisitSafety_token_idx" ON "VisitSafety"("tokenHash")`,
  `CREATE INDEX IF NOT EXISTS "VisitSafety_user_idx" ON "VisitSafety"("userId")`,
];
