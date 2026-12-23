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
  `CREATE UNIQUE INDEX IF NOT EXISTS "VisitSafety_token_idx" ON "VisitSafety"("tokenHash")`,
  `CREATE INDEX IF NOT EXISTS "VisitSafety_user_idx" ON "VisitSafety"("userId")`,
];
